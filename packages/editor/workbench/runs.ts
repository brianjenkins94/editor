import type { Observed } from "@brianjenkins94/tsval";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Environment, Observation, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Bablr } from "../bablr";
import type { ProfiledTime } from "./profile-times";
import { envelopeLine, evidencePath, evidenceText, foldBranches, foldPurity, foldReached, foldSamples, foldTimes, foldValues, fromStable, localEvidencePath, parseEvidence, parseReachers, parseSamples, parseStable, reachedBy, reachersPath, reachersText, reachKey, samplesText, stableOf, stableText, userSlug } from "@brianjenkins94/util/silo/evidence";
import { runsPath, samplesPath } from "@brianjenkins94/util/silo/layout";
import { fs } from "@zenfs/core";
import { blobOid } from "./git-engine";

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
	// (by file, where its functions' time went in a preview's CPU profiles: D-12, F-56)
	"profiled"?: Record<string, ProfiledTime[]>;
	// (the editor's own files that ran, each by its version: its blob oid as the build compiled it)
	"versions"?: Record<string, string>;
	// (what its gated calls did, F-64)
	"effects"?: RunEnvelope["effects"];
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
async function filesOf(root: string, entry: string, tests: Reached[], versions: Record<string, string>): Promise<Record<string, string>> {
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

// The keep before this one, so two of this browser's keeps never read the same evidence and lose one's tests.
let keeping: Promise<unknown> = Promise.resolve();

async function write(path: string, text: string) {
	await fs.promises.mkdir(path.slice(0, path.lastIndexOf("/")), { "recursive": true });
	await fs.promises.writeFile(path, text);
}

// A file's lines and sites as the spans BABLR's parse of it gives (D-10, D-11): for each, the span pickAnchor picks for
// its code. A line's code is the line, trimmed.
async function spansOf(bablr: Bablr, file: string, source: string, lines: number[], sites: { "start": number; "end": number }[]): Promise<{ "lines": Map<number, string>; "sites": (string | undefined)[] } | { "unparsable": string }> {
	if (lines.length === 0 && sites.length === 0) {
		return {
			"lines": new Map(),
			"sites": []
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
	]);

	if (unparsable !== undefined) {
		return { "unparsable": unparsable };
	}

	const spans = (refs ?? []).map((ref) => ref?.span);

	return {
		"lines": new Map(lines.flatMap((line, index) => (spans[index] === undefined
			? []
			: [
					[line, spans[index]] as const
				]))),
		"sites": spans.slice(lines.length)
	};
}

// A file's evidence, folded: from this machine's counts, or what's committed where it has none.
async function keepFile(root: string, envelope: RunEnvelope, file: string, fold: (known: Observation[]) => Observation[]): Promise<Observation[]> {
	const local = `${root}/${localEvidencePath(envelope.user, envelope.environment, file)}`;
	const committed = `${root}/${evidencePath(envelope.user, envelope.environment, file)}`;
	const counted = readText(local);
	const shared = readText(committed);
	const folded = fold(counted === ""
		? fromStable(parseStable(shared))
		: parseEvidence(counted));
	const stable = stableText(stableOf(folded), shared);

	await write(local, evidenceText(folded, counted));

	if (stable !== shared) {
		await write(committed, stable);
	}

	return folded;
}

// A file's samples, on this machine only (D-11): each value site's newest distinct values, while its evidence lasts.
async function keepSamples(root: string, file: string, folded: Observation[], reports: { "span": string; "values": (boolean | number | string)[] }[]) {
	const path = `${root}/${samplesPath(file)}`;
	const known = readText(path);
	const samples = foldSamples(parseSamples(known), reports, new Set(folded.filter((observation) => observation.kind === "value").map((observation) => observation.span)));

	if (samples.length > 0 || known !== "") {
		await write(path, samplesText(samples));
	}
}

// What a run's tests and ways in reached, kept in its user's evidence for its environment (D-10): each comes off what it
// reached before, and goes on the statements it reached now. A run tsval observed folds in its values, branches and
// functions' purity too (D-11, D-12), and a site of a file it reached that it didn't observe fades. What's in a file BABLR can't parse isn't kept:
// the files, each with why.
function keepEvidence(root: string, bablr: Bablr, envelope: RunEnvelope, replaced: NonNullable<Ended["reach"]>["replaced"], tests: Reached[], observed: Ended["observed"], profiled: Ended["profiled"], parent: Logger): Promise<Record<string, string>> {
	const kept = keeping.catch(() => undefined).then(async function() {
		using span = parent.span("editor.workbench.runs.evidence", { "tests": tests.length });
		const listed = `${root}/${reachersPath(envelope.user, envelope.environment)}`;
		const before = parseReachers(readText(listed));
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
		const unparsed: Record<string, string> = {};
		const run = { "id": envelope.id, "at": envelope.endedAt };

		for (const file of files) {
			const lines = [
				...new Set(tests.flatMap((test) => test.ran[file] ?? []))
			];
			const { values = [], branches = [], purity = [] } = observed?.[file] ?? {};
			const times = profiled?.[file] ?? [];
			const found = await spansOf(bablr, file, readText(`${root}/${file}`), lines, [
				...values,
				...branches,
				...purity,
				...times
			]);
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

			const counts = Object.keys(reached).map((span) => ({ "span": span, "count": 1 }));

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
			const folded = await keepFile(root, envelope, file, function(known) {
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

		await write(listed, reachersText([
			...before.filter((reacher) => !going.has(reacher.key)),
			...now
		]));

		span.end({ "files": files.size, "unparsed": Object.keys(unparsed).length });

		return unparsed;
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
// .silo/runs, and what it ran in its user's evidence (D-10). One that ends is kept once, as it ends; one that lasts is
// kept again as it goes, under the same id, in .silo/local/runs.
export function startRun(root: string, started: Started, bablr: Bablr, parent: Logger): Run {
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
					: { "tests": ended.tests },
				...ended.effects === undefined || ended.effects.length === 0
					? {}
					: { "effects": ended.effects }
			};
			const scope = started.lasts === true
				? "local"
				: undefined;
			const kept = `${root}/${runsPath(user, scope)}`;
			const unparsed = ended.reach === undefined
				? {}
				: await keepEvidence(root, bablr, envelope, ended.reach.replaced, here.tests, ended.observed, ended.profiled, span);

			if (Object.keys(unparsed).length > 0) {
				envelope.unparsed = unparsed;
			}

			await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
			await fs.promises.appendFile(kept, envelopeLine(envelope));

			span.end({ "kept": kept, "files": Object.keys(envelope.files).length });

			return envelope;
		}
	};
}
