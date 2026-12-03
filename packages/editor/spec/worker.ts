import type { SpecResult } from ".";
import type { Hub } from "@brianjenkins94/hub";
import type { Fetched, Outcome, Routed } from "@brianjenkins94/playwright";
import { createHub, createRpcClient, portTransport } from "@brianjenkins94/hub";
import { expect as playwrightExpect, Page } from "@brianjenkins94/playwright";

const specHub = createHub({ "id": "spec" });

const coverage = new BroadcastChannel("editor.coverage");

const LISTEN_MS = 1000;

async function asked(question: Record<string, unknown>): Promise<{ "realm": string; "ran"?: Record<string, [number, number][]> }[]> {
	const nonce = crypto.randomUUID();
	const heard = [];
	const listener = (event: MessageEvent) => {
		if (event.data?.answer === nonce) {
			heard.push(event.data);
		}
	};

	coverage.addEventListener("message", listener);
	coverage.postMessage({ ...question, "nonce": nonce });
	await new Promise((resolve) => {
		setTimeout(resolve, LISTEN_MS);
	});
	coverage.removeEventListener("message", listener);

	return heard;
}

async function realms() {
	return (await asked({ "ask": "realms" })).map((answer) => answer.realm);
}

async function ranSince(before: string[], ran: Record<string, number[]> = {}) {
	const fresh = (await realms()).filter((realm) => !before.includes(realm));
	const lines = Object.fromEntries(Object.entries(ran).map(([file, started]) => [file, new Set(started)]));

	for (const answer of fresh.length > 0 ? await asked({ "ask": "ran", "realms": fresh }) : []) {
		for (const [file, statements] of Object.entries(answer.ran ?? {})) {
			for (const [line] of statements) {
				(lines[file] ??= new Set()).add(line);
			}
		}
	}

	return Object.fromEntries(Object.entries(lines).map(([file, started]) => [file, [...started].toSorted((one, other) => one - other)]));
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

	Object.assign(globalThis, {
		"__editorPlaywright": editorPlaywright(hub, async () => {
			ran = await ranSince(before, ran);
		}),
		"__editorTest": async (kind: string, titles?: string, outcome?: SpecResult["outcome"], error?: string) => {
			if (kind === "start") {
				ran = undefined;
				before = await realms();
			} else if (kind === "end") {
				results.push({ "titles": JSON.parse(titles!) as string[], "outcome": outcome!, ...error === undefined ? {} : { "error": error }, ...ran === undefined ? {} : { "ran": ran } });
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
