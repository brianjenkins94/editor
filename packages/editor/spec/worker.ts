import type { SpecResult } from ".";
import type { Hub } from "@brianjenkins94/hub";
import { createHub, portTransport } from "@brianjenkins94/hub";
import { askRealms, linesRan, versionsOf } from "../shared/coverage";
import { editorPlaywright } from "./playwright-host";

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
	const { url, runner, helpers, builtins, hub } = event.data as { "url": string; "runner": string; "helpers": string; "builtins": string[]; "hub": MessagePort };

	specHub.link(portTransport(hub));
	runSpecFile(url, runner, helpers, builtins, specHub).then((results) => {
		postMessage({ "results": results });
	}, (error: unknown) => {
		postMessage({ "error": error instanceof Error ? error.message : String(error) });
	});
}, { "once": true });

export async function runSpecFile(url: string, runner: string, helpers: string, builtins: string[], hub: Hub): Promise<SpecResult[]> {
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
	// would carry its `__virtual__` referrer, and the service worker would send it to the spec's server instead. So are
	// Node's built-ins (builtins.ts), which a module of the spec's imports.
	await import(/* @vite-ignore */ helpers);
	await Promise.all(builtins.map(async (builtin) => import(/* @vite-ignore */ builtin)));
	await import(/* @vite-ignore */ url);

	return done;
}
