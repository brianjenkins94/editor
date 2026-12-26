import type { Observed } from "@brianjenkins94/tsval";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Environment, Observation, Placed, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Present, Shared } from "@brianjenkins94/util/silo/reduce";
import type { Bablr } from "../bablr";
import type { Took } from "../shared/coverage";
import type { ProfiledTime } from "./profile-times";
import type { NoticedRun, Verdict } from "../shared/test-standing";
import { isEntry } from "@brianjenkins94/util/env";
import { placer } from "@brianjenkins94/util/silo/carry";
import { envelopeLine, environmentKey, evidenceText, foldBranches, foldPurity, foldReached, foldSamples, foldTimes, foldValues, fromStable, localEvidencePath, parseEvidence, parseReachers, parseRuns, parseSamples, reachedBy, reachersText, reachKey, samplesText, userSlug } from "@brianjenkins94/util/silo/evidence";
import { LOCAL_DIR, localReachersPathFor, localTimesDir, rawRunsPath, runsPath, runtimeOf, samplesPath, sharedEvidenceDir, SILO_DIR } from "@brianjenkins94/util/silo/layout";
import { foldTimed, parseShared, parseTimed, reduce, timedText } from "@brianjenkins94/util/silo/reduce";
import { fs } from "@zenfs/core";
import { functionsOf } from "../../silo/src/profile/functions";
import { blobOid } from "../shared/blob-oid";
import { adding, refreshed } from "./tabs";

// What a run is, said once as it starts: what to call it, the file it runs, and what runs it (tsval, or the browser).
// One that lasts, like the editor as it's used, is kept again as it goes, so its envelope stays on this machine (D-6).
export interface Started { "title": string; "entry": string; "runtime": Environment["runtime"]; "lasts"?: true }

// What a test or a way in ran: the lines of each file, counted from 0.
export interface Reached { "file": string; "name": string; "ran": Record<string, number[]> }

// What a run comes to: its exit, and whether its user stopped it; each test's outcome, if it has tests; and what each
// test or way in ran, with which of those kept before it replaces.
export interface Ended {
	"exit": number;
	"stopped"?: true;
	"tests"?: RunEnvelope["tests"];
	"reach"?: { "tests": Reached[]; "replaced": (test: { "file": string; "name": string }) => boolean };
	// (by file, what went through its value sites and branches, and how its functions' calls went, where tsval ran it: D-11, D-12)
	"observed"?: Record<string, Observed>;
	// (by file, where its functions' time went, for the code to say: D-12, F-56)
	"profiled"?: Record<string, ProfiledTime[]>;
	// (how long it was on each statement, by its own sampler: shared/sampler.ts)
	"took"?: Took[];
	// (the editor's own files that ran, each by its version: its blob oid as the build compiled it)
	"versions"?: Record<string, string>;
	// (what its gated calls did, F-64)
	"effects"?: RunEnvelope["effects"];
	// (what a check of a file's tests found of each, F-125)
	"noticed"?: Verdict[];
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
async function filesOf(root: string, entry: string, tests: Reached[], versions: Record<string, string>, noticed: Verdict[] = []): Promise<Record<string, string>> {
	const files = new Set([
		entry,
		...tests.flatMap((test) => Object.keys(test.ran)),
		...noticed.map(({ id }) => id.slice(0, id.indexOf("#")))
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

// The keep before this one, so two of this browser's keeps never read the same list of tests and lose one's.
let keeping: Promise<unknown> = Promise.resolve();
// (each file whose evidence is being kept, by its path: another run's of it waits for the one before)
const placing = new Map<string, Promise<unknown>>();
// (each run being kept, until its envelope is too, which comes after what it saw)
const ending = new Set<Promise<unknown>>();

async function write(path: string, text: string) {
	await fs.promises.mkdir(path.slice(0, path.lastIndexOf("/")), { "recursive": true });
	await fs.promises.writeFile(path, text);
}

// A file's lines and sites as the spans BABLR's parse of it gives (D-10, D-11): for each, the span pickAnchor picks for
// its code, and where each span is in this version of the file (`placed`). A line's code is the line, trimmed.
async function spansOf(bablr: Bablr, file: string, source: string, lines: number[], sites: { "start": number; "end": number }[], own: boolean): Promise<{ "lines": Map<number, string>; "sites": (string | undefined)[]; "placed": Map<string, Placed> } | { "unparsable": string }> {
	if (lines.length === 0 && sites.length === 0) {
		return {
			"lines": new Map(),
			"sites": [],
			"placed": new Map()
		};
	}

	const starts = [0];

	for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) {
		starts.push(index + 1);
	}

	const ranges = lines.map(function(line) {
		const start = starts[line] ?? source.length;
		const code = source.slice(start, (starts[line + 1] ?? source.length + 1) - 1);

		return {
			"start": start + code.length - code.trimStart().length,
			"end": start + code.trimEnd().length
		};
	});
	const { refs, unparsable } = await bablr.refer(source, file, [
		...ranges,
		...sites.map(({ start, end }) => ({ "start": start, "end": end }))
	], own);

	if (unparsable !== undefined) {
		return { "unparsable": unparsable };
	}

	const spans = (refs ?? []).map((ref) => ref?.span);
	const place = placer(source);

	return {
		"placed": new Map((refs ?? []).flatMap((ref) => (ref?.baseline === undefined
			? []
			: [
					[
						ref.span,
						{
							"version": ref.baseline.blob,
							"at": place(ref.baseline.start, ref.baseline.end)
						}
					] as const
				]))),
		"lines": new Map(lines.flatMap((line, index) => (spans[index] === undefined
			? []
			: [
					[line, spans[index]] as const
				]))),
		"sites": spans.slice(lines.length)
	};
}

// What a person's commits have shared of their evidence in an environment, whatever its browser's version.
function sharedOf(root: string, envelope: RunEnvelope): Shared {
	const folder = `${root}/${sharedEvidenceDir(envelope.user, runtimeOf(environmentKey(envelope.environment)))}`;

	return parseShared(fs.existsSync(folder)
		? fs.readdirSync(folder).map((name) => readText(`${folder}/${name}`))
		: []);
}

// A file's evidence, folded: from this machine's counts, or what's shared where it has none.
async function keepFile(root: string, envelope: RunEnvelope, file: string, shared: () => Shared, fold: (known: Observation[]) => Observation[]): Promise<Observation[]> {
	const local = `${root}/${localEvidencePath(envelope.user, envelope.environment, file)}`;

	return adding(local, async function() {
		const counted = readText(local);
		const folded = fold(counted === ""
			? fromStable(shared().files[file] ?? [])
			: parseEvidence(counted));

		await write(local, evidenceText(folded, counted));

		return folded;
	});
}

// A file's samples, on this machine only (D-11): each value site's newest distinct values, while its evidence lasts.
async function keepSamples(root: string, file: string, folded: Observation[], reports: { "span": string; "values": (boolean | number | string)[] }[]) {
	const path = `${root}/${samplesPath(file)}`;

	await adding(path, async function() {
		const known = readText(path);
		const samples = foldSamples(parseSamples(known), reports, new Set(folded.filter((observation) => observation.kind === "value").map((observation) => observation.span)));

		if (samples.length > 0 || known !== "") {
			await write(path, samplesText(samples));
		}
	});
}

// What a run's tests and ways in reached, kept in its user's evidence for its environment (D-10): each comes off what it
// reached before, and goes on the statements it reached now. A run tsval observed folds in its values, branches and
// functions' purity too (D-11, D-12), and a site of a file it reached that it didn't observe fades. What's in a file BABLR can't parse isn't kept:
// the files, each with why. Each file is kept as soon as it's placed, the one in front of its person first and then what was
// run (bablr's `refer`), and only a run of the same file waits for the one before (F-80).
async function keepEvidence(root: string, bablr: Bablr, envelope: RunEnvelope, replaced: NonNullable<Ended["reach"]>["replaced"], tests: Reached[], observed: Ended["observed"], profiled: Ended["profiled"], parent: Logger): Promise<Record<string, string>> {
	using span = parent.span("editor.workbench.runs.evidence", { "tests": tests.length });
	const unparsed: Record<string, string> = {};
	const listed = `${root}/${localReachersPathFor(envelope.user, environmentKey(envelope.environment))}`;
	const listing = keeping.catch(() => undefined).then(async function() {
		let read: Shared | undefined;

		function shared(): Shared {
			read ??= sharedOf(root, envelope);

			return read;
		}

		const listedNow = () => (fs.existsSync(listed)
			? parseReachers(readText(listed))
			: shared().reachers);

		await refreshed(listed);

		const before = listedNow();
		const now = tests.map((test) => ({
			"key": reachKey(test.file, test.name),
			"file": test.file,
			"name": test.name,
			"at": envelope.endedAt,
			"files": Object.keys(test.ran)
		}));
		const going = new Set([
			...before.filter((reacher) => replaced(reacher)).map((reacher) => reacher.key),
			...now.map((reacher) => reacher.key)
		]);
		const files = new Set([
			...before,
			...now
		].filter((reacher) => going.has(reacher.key)).flatMap((reacher) => reacher.files));
		const own = new Set([envelope.entry, ...tests.map((test) => test.file)]);
		const run = { "id": envelope.id, "at": envelope.endedAt };
		await adding(listed, async () => write(listed, reachersText([
			...listedNow().filter((reacher) => !going.has(reacher.key)),
			...now
		])));

		// (each file's spans asked at once, so BABLR's workers parse them side by side)
		return [...files].map(async function(file) {
			const spans = spansOf(bablr, file, readText(`${root}/${file}`), [
				...new Set(tests.flatMap((test) => test.ran[file] ?? []))
			], [
				...observed?.[file]?.values ?? [],
				...observed?.[file]?.branches ?? [],
				...observed?.[file]?.purity ?? [],
				...profiled?.[file] ?? []
			], own.has(file));
			const path = `${root}/${localEvidencePath(envelope.user, envelope.environment, file)}`;
			const placed = Promise.allSettled([placing.get(path)]).then(async () => keepPlaced(file, await spans));

			// (one that fails throws where it's kept, not while the one before it is)
			spans.catch(() => undefined);
			placing.set(path, placed);

			try {
				await placed;
			} finally {
				if (placing.get(path) === placed) {
					placing.delete(path);
				}
			}
		});

		async function keepPlaced(file: string, found: Awaited<ReturnType<typeof spansOf>>): Promise<void> {
			const { values = [], branches = [], purity = [] } = observed?.[file] ?? {};
			const times = profiled?.[file] ?? [];
			const spans = "lines" in found
				? found.lines
				: new Map<number, string>();
			const sites = "sites" in found
				? found.sites
				: [];
			const reached: Record<string, string[]> = {};

			if ("unparsable" in found) {
				unparsed[file] = found.unparsable;
			}

			for (const test of tests) {
				for (const span of new Set((test.ran[file] ?? []).map((line) => spans.get(line)).filter((each) => each !== undefined))) {
					(reached[span] ??= []).push(reachKey(test.file, test.name));
				}
			}

			const placed = "placed" in found
				? found.placed
				: new Map<string, Placed>();
			const counts = Object.keys(reached).map((span) => ({
				"span": span,
				"count": 1,
				...placed.get(span)
			}));

			const seen = values.flatMap((value, index) => (sites[index] === undefined
				? []
				: [
						{ ...value, "span": sites[index] }
					]));
			const taken = branches.flatMap((branch, index) => (sites[values.length + index] === undefined
				? []
				: [
						{ "span": sites[values.length + index], "arms": branch.arms }
					]));
			const calls = purity.flatMap(({ start, end, ...each }, index) => (sites[values.length + branches.length + index] === undefined
				? []
				: [
						{ ...each, "span": sites[values.length + branches.length + index] }
					]));
			const timed = times.flatMap(({ start, end, ...each }, index) => (sites[values.length + branches.length + purity.length + index] === undefined
				? []
				: [
						{ ...each, "span": sites[values.length + branches.length + purity.length + index] }
					]));
			const folded = await keepFile(root, envelope, file, shared, function(known) {
				const reachedNow = reachedBy(counts.length > 0
					? foldReached(known, counts, run)
					: known, going, reached);

				const ran = observed === undefined
					? reachedNow
					: foldPurity(foldBranches(foldValues(reachedNow, seen, run), taken, run), calls, run);

				// (only a run that profiled the file says anything of its time)
				return timed.length > 0
					? foldTimes(ran, timed, run)
					: ran;
			});

			if (observed !== undefined) {
				await keepSamples(root, file, folded, seen.map(({ span, samples }) => ({ "span": span, "values": samples })));
			}
		}
	});

	keeping = listing;

	const files = await listing;

	await Promise.all(files);
	// (again, now each is kept: what reads them all, as the Backlog pane does, reads them as the list is written)
	await adding(listed, async () => write(listed, readText(listed)));
	span.end({ "files": files.length, "unparsed": Object.keys(unparsed).length });

	return unparsed;
}

// Each function's own time in a run, by its name, put on its program's latest, as silo test keeps Node's, for a commit to share
// as statistics (D-50): as ms of each second the run was busy, so a page open for a minute compares with one open for an hour. A file that's not the workspace's, or has changed since the run had it, says nothing.
async function keepTimes(root: string, envelope: RunEnvelope, took: Took[], parent: Logger): Promise<void> {
	using span = parent.span("editor.workbench.runs.times", { "entry": envelope.entry });
	const { "default": ts } = await import("typescript");
	const now: Parameters<typeof foldTimed>[1] = [];

	for (const [file, its] of Map.groupBy(took, (each) => each.file)) {
		if (!fs.existsSync(`${root}/${file}`)) {
			continue;
		}

		const source = readText(`${root}/${file}`);
		const version = await blobOid(source);
		const functionAt = functionsOf(ts, file, source);

		now.push(...its.filter((each) => each.version === undefined || each.version === version).map(({ line, character, ms }) => ({
			"file": file,
			"function": functionAt(line, character),
			"ms": ms
		})));
	}

	const busyMs = now.reduce((sum, each) => sum + each.ms, 0);

	if (busyMs > 0) {
		const path = `${root}/${localTimesDir(envelope.user)}/${environmentKey(envelope.environment)}/${envelope.entry}.jsonl`;

		await adding(path, async () => write(path, timedText(foldTimed(parseTimed(readText(path)), now.map((each) => ({ ...each, "ms": each.ms * 1000 / busyMs }))))));
	}

	span.end({ "ms": Math.round(busyMs), "functions": new Set(now.map((each) => each.file + "\0" + each.function)).size });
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

// Every run of the editor's starts here, said once what it is, and is kept on this machine as silo keeps a run: its
// envelope in .silo/local/raw, and what it ran in its user's evidence (D-10), until a commit shares what they add
// (shareRuns). One that ends is kept once, as it ends; one that lasts is kept again as it goes, under the same id, in
// .silo/local/runs.
export function startRun(root: string, started: Started, bablr: Bablr, parent: Logger, id: string = crypto.randomUUID()): Run {
	const startedAt = new Date().toISOString();

	const keep = async (ended: Ended): Promise<RunEnvelope> => {
		using span = parent.span("editor.workbench.runs.keep", { "entry": started.entry });
		const user = userSlug(readText(`${root}/.git/config`)) ?? "local";
		const endedAt = new Date().toISOString();
		const here = keptHere(root, ended);
		const envelope: NoticedRun = {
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
			"files": await filesOf(root, started.entry, here.tests, here.versions, ended.noticed),
			...ended.tests === undefined
				? {}
				: { "tests": ended.tests },
			...ended.effects === undefined || ended.effects.length === 0
				? {}
				: { "effects": ended.effects },
			...ended.noticed === undefined
				? {}
				: { "noticed": ended.noticed }
		};
		const kept = `${root}/${started.lasts === true
			? runsPath(user, "local")
			: rawRunsPath(user)}`;

		// (kept, with its times, before its evidence, which waits for BABLR to parse what ran, for minutes the first time: the
		// tab can close by then)
		await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
		await adding(kept, async () => fs.promises.appendFile(kept, envelopeLine(envelope)));

		if (ended.took !== undefined) {
			await keepTimes(root, envelope, ended.took, span);
		}

		const unparsed = ended.reach === undefined
			? {}
			: await keepEvidence(root, bablr, envelope, ended.reach.replaced, here.tests, ended.observed, ended.profiled, span);

		if (Object.keys(unparsed).length > 0) {
			envelope.unparsed = unparsed;
			// (again, saying so: an id's last line is the one read)
			await adding(kept, async () => fs.promises.appendFile(kept, envelopeLine(envelope)));
		}

		span.end({ "kept": kept, "files": Object.keys(envelope.files).length });

		return envelope;
	};

	return {
		"id": id,
		"keep": async function(ended) {
			const kept = keep(ended);

			ending.add(kept);

			try {
				return await kept;
			} finally {
				ending.delete(kept);
			}
		}
	};
}

async function filesUnder(dir: string): Promise<string[]> {
	const entries = await fs.promises.readdir(dir, { "withFileTypes": true }).catch(() => []);
	const found = await Promise.all(entries.map(async (entry) => (entry.isDirectory()
		? filesUnder(`${dir}/${entry.name}`)
		: [`${dir}/${entry.name}`])));

	return found.flat();
}

// What a commit of everything shares of this machine's runs, theirs whose git config it is (util's silo/reduce): what's
// kept of code that's gone goes (`present`). It waits on the runs being kept, so one that has just ended is in it.
export async function shareRuns(root: string, present: Present, parent: Logger): Promise<void> {
	await Promise.allSettled(ending);

	const sharing = keeping.catch(() => undefined).then(async function() {
		await Promise.allSettled(placing.values());

		using span = parent.span("editor.workbench.runs.share");

		await refreshed(`${root}/${LOCAL_DIR}`);

		span.end(await reduce(root, userSlug(readText(`${root}/.git/config`)) ?? "local", present, span));
	});

	keeping = sharing;

	return sharing;
}

// (lines a file doesn't have yet, appended, as git's union merge folds two people's .jsonl)
async function fold(path: string, added: string[]): Promise<void> {
	const known = new Set(readText(path).split("\n"));
	const fresh = added.filter((line) => line !== "" && !known.has(line));

	if (fresh.length > 0) {
		await fs.promises.mkdir(path.slice(0, path.lastIndexOf("/")), { "recursive": true });
		await fs.promises.appendFile(path, fresh.join("\n") + "\n");
	}
}

// What was kept as `local`, before its person signed in, moved to the name signing in gives (D-35): each run made
// theirs, and the evidence folded into theirs. It waits on a keep going on, as a keep waits on the one before.
export async function moveLocal(root: string, parent: Logger): Promise<void> {
	const moving = keeping.catch(() => undefined).then(async function() {
		await Promise.allSettled(placing.values());

		using span = parent.span("editor.workbench.runs.move");
		const user = userSlug(readText(`${root}/.git/config`));

		if (user === undefined || user === "local") {
			return;
		}

		// (what a commit has shared as `local` as well as this machine's own)
		const runs = [
			rawRunsPath("local"),
			runsPath("local")
		].map((file) => `${root}/${file}`);
		const moved = parseRuns(runs.map(readText).join("\n")).map((run) => envelopeLine({
			...run,
			"user": user
		}).trimEnd());

		await fold(`${root}/${rawRunsPath(user)}`, moved);

		const files: string[] = [];

		for (const evidence of [`${root}/${LOCAL_DIR}/evidence`, `${root}/${SILO_DIR}/evidence`]) {
			for (const file of await filesUnder(`${evidence}/local`)) {
				await fold(`${evidence}/${user}${file.slice(`${evidence}/local`.length)}`, readText(file).split("\n"));
				files.push(file);
			}

			await fs.promises.rm(`${evidence}/local`, { "recursive": true, "force": true });
		}

		for (const file of runs) {
			await fs.promises.rm(file, { "force": true });
		}

		span.end({ "runs": moved.length, "files": files.length });
	});

	keeping = moving;

	return moving;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { log } = await import("@brianjenkins94/util/logger");

	const { "codeSpans": bablr } = await import("../test/bablr-stand-in");
	const lines = (text: string) => text.split("\n").filter((line) => line !== "");
	const root = await fs.promises.mkdtemp("/runs-");

	try {
		const MATH = "export function add(one, other) {\n\treturn one + other;\n}\n\nexport function times(one, other) {\n\treturn one * other;\n}\n";

		await write(`${root}/.git/config`, "[user]\n\tname = Ann\n\temail = ann@example.com\n");
		await write(`${root}/math.ts`, MATH);
		await write(`${root}/math.test.ts`, "test(\"adds\");\ntest(\"times\");\n");
		await write(`${root}/packages/tsval/src/index.ts`, "export const held = true;\n");

		const user = userSlug(readText(`${root}/.git/config`));
		const reaching = (name: string, ran: Record<string, number[]>) => ({ "file": "math.test.ts", "name": name, "ran": ran });

		// A run that ends is kept as it ends, on this machine: its envelope, each file it ran by its blob oid, and what each
		// test reached in its user's evidence, on the statements of each file.
		const tested = startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log);
		const adds = tested.keep({
			"exit": 0,
			"tests": [
				{ "id": "math.test.ts > adds", "outcome": "pass" }
			],
			"reach": {
				"tests": [
					reaching("adds", {
						"math.ts": [1],
						"packages/tsval/src/index.ts": [0],
						"packages/almostnode/runtime.ts": [3]
					})
				],
				"replaced": () => false
			},
			// (the editor's own, by their versions as the build compiled them: tsval's the workspace holds, almostnode's it doesn't)
			"versions": { "packages/tsval/src/index.ts": "tsval-version", "packages/almostnode/runtime.ts": "almostnode-version" }
		});
		// Each keep after the one before: two at once both keep what they reached.
		const times = startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log).keep({
			"exit": 1,
			"stopped": true,
			"reach": {
				"tests": [
					reaching("times", {
						"math.ts": [5]
					})
				],
				"replaced": () => false
			}
		});
		const [envelope, stopped] = await Promise.all([adds, times]);
		const kept = lines(readText(`${root}/${rawRunsPath(user)}`)).map((line) => JSON.parse(line) as RunEnvelope);

		assert.deepEqual(kept.map((each) => each.id).toSorted(), [envelope.id, stopped.id].toSorted());
		assert.deepEqual([
			envelope.environment.runtime,
			envelope.exit,
			envelope.stopped,
			envelope.tests
		], [
			"tsval",
			0,
			undefined,
			[
				{ "id": "math.test.ts > adds", "outcome": "pass" }
			]
		]);
		assert.deepEqual([stopped.exit, stopped.stopped], [1, true]);

		// A program's files by their text in the workspace; the editor's own by its version, and only where the workspace
		// holds it: almostnode's lines aren't this repository's to keep.
		assert.deepEqual(envelope.files, {
			"math.test.ts": await blobOid(readText(`${root}/math.test.ts`)),
			"math.ts": await blobOid(MATH),
			"packages/tsval/src/index.ts": "tsval-version"
		});

		const reached = (file: string) => Object.fromEntries(parseEvidence(readText(`${root}/${localEvidencePath(user, envelope.environment, file)}`)).filter((observation) => observation.kind === "reached").map((observation) => [observation.span, observation.by]));

		assert.deepEqual(reached("math.ts"), {
			"code:return one + other;": [
				reachKey("math.test.ts", "adds")
			],
			"code:return one * other;": [
				reachKey("math.test.ts", "times")
			]
		});
		assert.deepEqual(Object.keys(reached("packages/tsval/src/index.ts")), ["code:export const held = true;"]);
		assert.equal(fs.existsSync(`${root}/${localEvidencePath(user, envelope.environment, "packages/almostnode/runtime.ts")}`), false);
		assert.deepEqual(parseReachers(readText(`${root}/${localReachersPathFor(user, environmentKey(envelope.environment))}`)).map((reacher) => reacher.name).toSorted(), ["adds", "times"]);

		// A test run again replaces what it reached before.
		await startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log).keep({
			"exit": 0,
			"reach": {
				"tests": [
					reaching("adds", {
						"math.ts": [5]
					})
				],
				"replaced": (test) => test.name === "adds"
			}
		});
		assert.deepEqual(reached("math.ts"), {
			"code:return one + other;": undefined,
			"code:return one * other;": [
				reachKey("math.test.ts", "adds"),
				reachKey("math.test.ts", "times")
			].toSorted()
		});

		// One that lasts, the editor as it's used, is kept again as it goes, under the same id, on this machine.
		const used = startRun(root, {
			"title": "the editor",
			"entry": "math.ts",
			"runtime": "preview",
			"lasts": true
		}, bablr, log);

		await used.keep({ "exit": 0 });
		await used.keep({ "exit": 0 });
		assert.deepEqual(lines(readText(`${root}/${runsPath(user, "local")}`)).map((line) => (JSON.parse(line) as RunEnvelope).id), [used.id, used.id]);
		assert.equal(lines(readText(`${root}/${rawRunsPath(user)}`)).length, 3);

		// A commit made as a run ends waits for it to be kept. (its envelope, which is what's reduced: in Node the reduction
		// itself reads the disk, not this test's files)
		const ends = startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log);
		const ended = ends.keep({
			"exit": 0,
			"tests": [
				{ "id": "math.test.ts > adds", "outcome": "pass" }
			],
			"reach": {
				"tests": [
					reaching("adds", {
						"math.ts": [1]
					})
				],
				"replaced": (test) => test.name === "adds"
			}
		});

		await shareRuns(root, async () => undefined, log);
		assert.ok(parseRuns(readText(`${root}/${rawRunsPath(user)}`)).some((run) => run.id === ends.id));
		await ended;

		// A run is kept as it ends, though what it ran is still being parsed for its evidence: the tab can close by then.
		const parses = Promise.withResolvers<void>();
		const slow = startRun(root, { "title": "Run File math.ts", "entry": "math.ts", "runtime": "tsval" }, {
			"refer": async (...asked) => {
				await parses.promise;

				return bablr.refer(...asked);
			}
		}, log);
		const slowly = slow.keep({
			"exit": 0,
			"reach": {
				"tests": [
					reaching("times", {
						"math.ts": [5]
					})
				],
				"replaced": () => false
			}
		});

		while (!parseRuns(readText(`${root}/${rawRunsPath(user)}`)).some((run) => run.id === slow.id)) {
			await new Promise((resolve) => { setTimeout(resolve, 5); });
		}

		parses.resolve();
		await slowly;

		// A run's evidence doesn't wait for another's still being placed (F-80), and a commit waits for both.
		let placeMath: () => void;
		const held = new Promise<void>(function(resolve) {
			placeMath = resolve;
		});
		const unhurried: Bablr = {
			"refer": async function(source, file, ranges) {
				if (file === "math.ts") {
					await held;
				}

				return bablr.refer(source, file, ranges);
			}
		};
		const reaches = (name: string, file: string) => startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, unhurried, log).keep({
			"exit": 0,
			"reach": {
				"tests": [
					reaching(name, {
						[file]: [0]
					})
				],
				"replaced": () => false
			}
		});
		const waiting = reaches("slow", "math.ts");

		await write(`${root}/other.ts`, "export const other = true;\n");
		await reaches("quick", "other.ts");
		assert.deepEqual(Object.values(reached("other.ts")), [
			[reachKey("math.test.ts", "quick")]
		]);
		assert.equal(Object.values(reached("math.ts")).flat().includes(reachKey("math.test.ts", "slow")), false);

		placeMath();
		await waiting;
		assert.equal(Object.values(reached("math.ts")).flat().includes(reachKey("math.test.ts", "slow")), true);

		// What was kept before its person signed in is kept as `local`, and is theirs once they sign in (D-35).
		await fs.promises.rm(`${root}/.git/config`);

		const before = await startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log).keep({
			"exit": 0,
			"tests": [
				{ "id": "math.test.ts > adds", "outcome": "pass" }
			],
			"reach": {
				"tests": [
					reaching("adds", {
						"math.ts": [1]
					})
				],
				"replaced": () => false
			}
		});

		assert.equal(before.user, "local");
		assert.equal(fs.existsSync(`${root}/${localEvidencePath("local", before.environment, "math.ts")}`), true);

		await write(`${root}/.git/config`, "[user]\n\tname = Ann\n\temail = ann@example.com\n");
		await moveLocal(root, log);

		assert.equal(fs.existsSync(`${root}/${rawRunsPath("local")}`), false);
		assert.deepEqual(lines(readText(`${root}/${rawRunsPath(user)}`)).map((line) => JSON.parse(line) as RunEnvelope).filter((run) => run.id === before.id).map((run) => run.user), [user]);
		assert.equal(fs.existsSync(`${root}/${localEvidencePath("local", before.environment, "math.ts")}`), false);
		assert.ok(parseReachers(readText(`${root}/${localReachersPathFor(user, environmentKey(before.environment))}`)).some((reacher) => reacher.at === before.endedAt));

		// A machine with nothing of its own starts from what's shared: a run there of one test keeps what the others reached.
		// (shared as `local`, it's theirs too once they sign in)
		await fs.promises.rm(`${root}/.silo`, { "recursive": true });
		await write(`${root}/${sharedEvidenceDir("local", runtimeOf(environmentKey(before.environment)))}/root.jsonl`, [
			{
				"key": reachKey("math.test.ts", "times"),
				"file": "math.test.ts",
				"name": "times",
				"at": "2026-12-01T00:00:00.000Z"
			},
			{
				"group": "g1",
				"by": [
					reachKey("math.test.ts", "times")
				]
			},
			{
				"file": "math.ts",
				"group": "g1",
				"runs": 3,
				"spans": ["code:return one * other;"]
			}
		].map((line) => JSON.stringify(line) + "\n").join(""));
		await moveLocal(root, log);
		assert.equal(fs.existsSync(`${root}/${SILO_DIR}/evidence/local`), false);
		await startRun(root, { "title": "Run File math.test.ts", "entry": "math.test.ts", "runtime": "tsval" }, bablr, log).keep({
			"exit": 0,
			"reach": {
				"tests": [
					reaching("adds", {
						"math.ts": [5]
					})
				],
				"replaced": () => false
			}
		});
		assert.deepEqual(reached("math.ts"), {
			"code:return one * other;": [
				reachKey("math.test.ts", "adds"),
				reachKey("math.test.ts", "times")
			].toSorted()
		});
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
	}
}
