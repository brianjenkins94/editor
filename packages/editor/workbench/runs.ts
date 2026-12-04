import type { Logger } from "@brianjenkins94/util/logger";
import type { Environment, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { ReachRecord, TestReach } from "@brianjenkins94/util/silo/reach";
import { envelopeLine, userSlug } from "@brianjenkins94/util/silo/evidence";
import { reachPath, runsPath } from "@brianjenkins94/util/silo/layout";
import { parseReach, reachRecord, testsOf } from "@brianjenkins94/util/silo/reach";
import { fs } from "@zenfs/core";
import { blobOid } from "./git-engine";

// What a run is, said once as it starts: what to call it, the file it runs, and what runs it (tsval, or the browser).
// One that lasts, like the editor as it's used, is kept again as it goes, so its envelope stays on this machine (D-6).
export interface Started { "title": string; "entry": string; "runtime": Environment["runtime"]; "lasts"?: true }

// What a run comes to: its exit, and whether its user stopped it; each test's outcome, if it has tests; and what each
// test or way in ran, with which of reach.json's it replaces.
export interface Ended {
	"exit": number;
	"stopped"?: true;
	"tests"?: RunEnvelope["tests"];
	"reach"?: { "tests": TestReach[]; "replaced": (test: TestReach) => boolean };
	// (the editor's own files that ran, each by its version: its blob oid as the build compiled it)
	"versions"?: Record<string, string>;
}

export interface Run { "id": string; "keep": (ended: Ended) => Promise<RunEnvelope> }

interface UserAgentData { "brands"?: { "brand": string; "version": string }[]; "platform"?: string }

function engineOf(ua: string, agent: UserAgentData | undefined) {
	const chromium = agent?.brands?.find((brand) => brand.brand === "Chromium")?.version ?? /Chrom(?:e|ium)\/(\d+)/u.exec(ua)?.[1];
	const firefox = /Firefox\/(\d+)/u.exec(ua)?.[1];
	const safari = /Version\/(\d+)(?:\D.*)?Safari/u.exec(ua)?.[1];

	if (chromium !== undefined) {
		return `chromium-${chromium}`;
	}

	if (firefox !== undefined) {
		return `firefox-${firefox}`;
	}

	return safari === undefined
		? "unknown"
		: `webkit-${safari}`;
}

function osOf(ua: string, platform: string) {
	if (ua.includes("android")) {
		return "android";
	}

	if (/iphone|ipad/u.test(ua)) {
		return "ios";
	}

	if (platform.startsWith("mac")) {
		return "macos";
	}

	if (platform.startsWith("win")) {
		return "windows";
	}

	return platform.includes("linux")
		? "linux"
		: "unknown";
}

function environment(runtime: Environment["runtime"]): Environment {
	const agent = (navigator as Navigator & { "userAgentData"?: UserAgentData }).userAgentData;
	const memory = (navigator as Navigator & { "deviceMemory"?: number }).deviceMemory;

	return {
		"runtime": runtime,
		"engine": engineOf(navigator.userAgent, agent),
		"os": osOf(navigator.userAgent.toLowerCase(), (agent?.platform ?? navigator.platform).toLowerCase()),
		"cores": navigator.hardwareConcurrency,
		...memory === undefined
			? {}
			: { "memoryGb": memory },
		"name": "default"
	};
}

export function readText(path: string) {
	return fs.existsSync(path)
		? fs.readFileSync(path, "utf8")
		: "";
}

// Each file the run ran, by its blob oid: the editor's own by its version, as the build compiled it, and the rest (the
// entry, a program's files) as they are in the workspace, where tsval read them. An entry that's a folder has none.
async function filesOf(root: string, entry: string, tests: TestReach[], versions: Record<string, string>): Promise<Record<string, string>> {
	const files = new Set([
		entry,
		...tests.flatMap((test) => Object.keys(test.ran))
	]);
	const oids = await Promise.all([...files].map(async function(file): Promise<[string, string] | undefined> {
		if (versions[file] !== undefined) {
			return [file, versions[file]];
		}

		const path = `${root}/${file}`;

		return fs.existsSync(path) && fs.statSync(path).isFile()
			? [file, await blobOid(readText(path))]
			: undefined;
	}));

	return Object.fromEntries(oids.filter((oid) => oid !== undefined).toSorted(([one], [other]) => one.localeCompare(other)));
}

// The keep before this one, so two of this browser's keeps never read the same reach and lose one's lines.
let keeping: Promise<unknown> = Promise.resolve();

function keepReach(root: string, user: string, replaced: (test: TestReach) => boolean, tests: TestReach[], at: string): Promise<ReachRecord> {
	const reach = `${root}/${reachPath(user)}`;
	const kept = keeping.catch(() => undefined).then(async function() {
		const last = fs.existsSync(reach)
			? parseReach(readText(reach))
			: undefined;
		const record = reachRecord([
			...last === undefined
				? []
				: testsOf(last).filter((test) => !replaced(test)),
			...tests.map((test) => ({ ...test, "at": test.at ?? at }))
		], at);

		await fs.promises.mkdir(reach.slice(0, reach.lastIndexOf("/")), { "recursive": true });
		await fs.promises.writeFile(reach, JSON.stringify(record, undefined, 2) + "\n");

		return record;
	});

	keeping = kept;

	return kept;
}

// The editor's own files belong to its repository (D-6): what a run counted of tsval, almostnode or the workbench is kept
// only where the workspace holds that file, so a run in another repository keeps only that repository's lines.
function keptHere(root: string, ended: Ended) {
	const versions = ended.versions ?? {};
	const elsewhere = new Set(Object.keys(versions).filter((file) => !fs.existsSync(`${root}/${file}`)));

	return {
		"tests": (ended.reach?.tests ?? []).map((test) => ({
			...test,
			"ran": Object.fromEntries(Object.entries(test.ran).filter(([file]) => !elsewhere.has(file)))
		})),
		"versions": Object.fromEntries(Object.entries(versions).filter(([file]) => !elsewhere.has(file)))
	};
}

// Every run of the editor's starts here, said once what it is, and is kept as silo keeps a run: its envelope in
// .silo/runs, and what it ran in its user's .silo/reach/<user>.json. One that ends is kept once, as it ends; one that
// lasts is kept again as it goes, under the same id, in .silo/local/runs.
export function startRun(root: string, started: Started, parent: Logger): Run {
	const id = crypto.randomUUID();
	const startedAt = new Date().toISOString();

	return {
		"id": id,
		"keep": async function(ended) {
			using span = parent.span("editor.workbench.runs.keep", { "entry": started.entry });
			const user = userSlug(readText(`${root}/.git/config`)) ?? "local";
			const endedAt = new Date().toISOString();
			const here = keptHere(root, ended);
			const envelope: RunEnvelope = {
				"type": "run",
				"id": id,
				"title": started.title,
				"entry": started.entry,
				"cwd": "",
				"startedAt": startedAt,
				"endedAt": endedAt,
				"exit": ended.exit,
				...ended.stopped === undefined
					? {}
					: { "stopped": ended.stopped },
				"user": user,
				"environment": environment(started.runtime),
				"files": await filesOf(root, started.entry, here.tests, here.versions),
				...ended.tests === undefined
					? {}
					: { "tests": ended.tests }
			};
			const scope = started.lasts === true
				? "local"
				: undefined;
			const kept = `${root}/${runsPath(user, scope)}`;

			await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
			await fs.promises.appendFile(kept, envelopeLine(envelope));

			if (ended.reach !== undefined) {
				await keepReach(root, user, ended.reach.replaced, here.tests, endedAt);
			}

			span.end({ "kept": kept, "files": Object.keys(envelope.files).length });

			return envelope;
		}
	};
}
