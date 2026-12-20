import type { SpecResult } from ".";
import type { RealmAnswer, Took } from "../shared/coverage";
import type { Hub } from "@brianjenkins94/hub";
import { createHub, portTransport } from "@brianjenkins94/hub";
import { askRealms, linesRan, versionsOf, watchRealms } from "../shared/coverage";
import { serveFolder } from "./dev-server";
import { editorPlaywright } from "./playwright-host";

const specHub = createHub({ "id": "spec" });
// (the realms started while the spec runs: a test's preview pages)
const started = watchRealms();

// (each realm's time, as it last said: it says all of it each time)
const took = new Map<string, Took[]>();

// What the realms started since `before` ran, as their answers.
async function ranSince(before: string[]) {
	const fresh = started.realms().filter((realm) => !before.includes(realm));

	const answers = fresh.length > 0 ? await askRealms({ "ask": "ran", "realms": fresh }) : [];

	for (const answer of answers) {
		took.set(answer.realm, answer.took ?? []);
	}

	return answers;
}

// (this worker's own realm, where the spec's file runs, served counted: serve.ts; there once a counted module has loaded)
interface Own { "realm": string; "mark": (id: string) => void; "since": (id: string) => RealmAnswer["ran"] | undefined; "versions": (ran: RealmAnswer["ran"]) => RealmAnswer["versions"] }

function own() {
	return (globalThis as { "__evidence"?: Own }).__evidence;
}

// What this realm ran since the mark, as its answer: the spec's own lines, and the helpers' it called.
function ranHere(mark: string): RealmAnswer[] {
	const realm = own();
	const ran = realm?.since(mark);

	if (ran === undefined) {
		return [];
	}

	const answer = {
		"realm": realm.realm,
		"ran": ran,
		"versions": realm.versions(ran)
	};

	return [answer];
}

addEventListener("message", (event: MessageEvent) => {
	const { url, runner, helpers, builtins, hub } = event.data as { "url": string; "runner": string; "helpers": string; "builtins": string[]; "hub": MessagePort };

	specHub.link(portTransport(hub));
	runSpecFile(url, runner, helpers, builtins, specHub).then((results) => {
		postMessage({ "results": results, "took": [...took.values()].flat() });
	}, (error: unknown) => {
		postMessage({ "error": error instanceof Error ? error.message : String(error) });
	});
}, { "once": true });

async function runSpecFile(url: string, runner: string, helpers: string, builtins: string[], hub: Hub): Promise<SpecResult[]> {
	const results: SpecResult[] = [];
	const { "promise": done, resolve } = Promise.withResolvers<SpecResult[]>();
	let before: string[] = [];
	let ran: Record<string, number[]> | undefined;
	let versions: Record<string, string> = {};

	// (Buffer is a global, as in Node)
	Object.assign(globalThis, {
		"Buffer": Buffer,
		"__editorServe": async (folder: string) => serveFolder(hub, folder),
		"__editorPlaywright": editorPlaywright(hub, async () => {
			const answers = await ranSince(before);

			ran = linesRan(answers, ran);
			versions = versionsOf(answers, versions);
		}),
		"__editorTest": (kind: string, titles?: string, outcome?: SpecResult["outcome"], error?: string) => {
			if (kind === "start") {
				ran = undefined;
				before = started.realms();
				own()?.mark(titles ?? "");
			} else if (kind === "end") {
				const here = ranHere(titles ?? "");

				if (here.length > 0) {
					ran = linesRan(here, ran);
					versions = versionsOf(here, versions);
				}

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
