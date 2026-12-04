import type { SpecResult } from ".";
import type { Hub } from "@brianjenkins94/hub";
import type { Fetched, Outcome, Routed } from "@brianjenkins94/playwright";
import { createHub, createRpcClient, portTransport } from "@brianjenkins94/hub";
import { expect as playwrightExpect, Page } from "@brianjenkins94/playwright";
import { askRealms, linesRan, versionsOf } from "../shared/coverage";

const specHub = createHub({ "id": "spec" });

async function realms() {
	return (await askRealms({ "ask": "realms" })).map((answer) => answer.realm);
}

// What the realms started since `before` ran (a test's preview pages), as their answers.
async function ranSince(before: string[]) {
	const fresh = (await realms()).filter((realm) => !before.includes(realm));

	return fresh.length > 0 ? await askRealms({ "ask": "ran", "realms": fresh }) : [];
}

addEventListener("message", (event: MessageEvent) => {
	const { url, runner, helpers, hub } = event.data as { "url": string; "runner": string; "helpers": string; "hub": MessagePort };

	specHub.link(portTransport(hub));
	runSpecFile(url, runner, helpers, specHub).then((results) => {
		postMessage({ "results": results });
	}, (error: unknown) => {
		postMessage({ "error": error instanceof Error ? error.message : String(error) });
	});
}, { "once": true });

function editorPlaywright(hub: Hub, released: () => Promise<void>) {
	const rpc = createRpcClient(hub);
	const pageIds = new WeakMap<Page, string>();
	const playwrightCall = async (id: string, name: string, ...args: unknown[]): Promise<unknown> => rpc.request("playwright.run", { "page": id, "call": name, "args": args }, { "timeoutMs": 60_000, "waitForResponderMs": 10_000 });

	const playwright = {
		"page": (options: { "colorScheme"?: "light" | "dark" | null } = {}) => {
			const id = crypto.randomUUID();
			const emulated = options.colorScheme === undefined ? Promise.resolve() : playwrightCall(id, "emulate", { "colorScheme": options.colorScheme });
			const page = new Page({
				"run": async (op) => playwrightCall(id, "run", op) as Promise<Outcome>,
				"goto": async (url) => {
					await emulated;
					await playwrightCall(id, "goto", url);
				},
				"evaluate": async (source, arg) => playwrightCall(id, "evaluate", source, arg),
				"errors": async () => playwrightCall(id, "errors") as Promise<string[]>,
				"close": async () => playwright.release(page, false),
				"url": async () => playwrightCall(id, "url") as Promise<string>,
				"title": async () => playwrightCall(id, "title") as Promise<string>,
				"fetch": async (url, init) => playwrightCall(id, "fetch", url, init) as Promise<Fetched>,
				"routes": async (matches) => {
					await playwrightCall(id, "routes", matches);
				},
				"routed": async () => playwrightCall(id, "routed") as Promise<Routed[] | undefined>,
				"answer": async (held, answer) => {
					await playwrightCall(id, "answer", held, answer);
				}
			});

			pageIds.set(page, id);

			return page;
		},
		"release": async (page: Page, kept: boolean) => {
			const id = pageIds.get(page);

			if (id !== undefined) {
				await released();
				await playwrightCall(id, "release", kept);
			}
		},
		"expect": playwrightExpect
	};

	return playwright;
}

export async function runSpecFile(url: string, runner: string, helpers: string, hub: Hub): Promise<SpecResult[]> {
	const results: SpecResult[] = [];
	const { "promise": done, resolve } = Promise.withResolvers<SpecResult[]>();
	let before: string[] = [];
	let ran: Record<string, number[]> | undefined;
	let versions: Record<string, string> = {};

	Object.assign(globalThis, {
		"__editorPlaywright": editorPlaywright(hub, async () => {
			const answers = await ranSince(before);

			ran = linesRan(answers, ran);
			versions = versionsOf(answers, versions);
		}),
		"__editorTest": async (kind: string, titles?: string, outcome?: SpecResult["outcome"], error?: string) => {
			if (kind === "start") {
				ran = undefined;
				before = await realms();
			} else if (kind === "end") {
				results.push({ "titles": JSON.parse(titles!) as string[], "outcome": outcome!, ...error === undefined ? {} : { "error": error }, ...ran === undefined ? {} : { "ran": ran, "versions": versions } });
				ran = undefined;
			} else if (kind === "done") {
				resolve(results);
			}
		}
	});

	await import(/* @vite-ignore */ runner);

	// WARN: Imported before the spec so the module map answers the spec's import at this address. A spec's own request
	// would carry its `__virtual__` referrer, and the service worker would send it to the spec's server instead.
	await import(/* @vite-ignore */ helpers);
	await import(/* @vite-ignore */ url);

	return done;
}
