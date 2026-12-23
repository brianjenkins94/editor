import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import { isEntry } from "@brianjenkins94/util/env";
import { isTestFile } from "./test-selection";

// What a check of a file's tests found of one, kept in the check's run: the statement it noticed left out
// (`<path>:<line>`), or that it noticed none of those it was tried on, or why it couldn't be tried (F-125). One of a whole
// file that couldn't be is under the file's own id, `<file>#`.
export interface Verdict { "id": string; "tried": number; "noticed"?: string; "unchecked"?: string }

export type NoticedRun = RunEnvelope & { "noticed"?: Verdict[] };

// A file's tests that have never failed, over how many runs, and how many versions of the code they ran: the more its
// code has changed under a test that's always been green, the more there is to doubt. Or why the last check couldn't try
// them.
export interface Suspect { "file": string; "tests": string[]; "runs": number; "versions": number; "unchecked"?: string }

const fileOf = (id: string): string => id.slice(0, id.indexOf("#"));

const isInline = ({ file, tests }: Suspect): boolean => tests[0] === `${file}#`;

// The version of the code a run ran, as one: each file's but its tests'. A module's inline tests are in the code they
// test. (undefined for a run that says no more than its test file's)
function codeOf(run: RunEnvelope, file: string): string | undefined {
	const code = Object.entries(run.files).filter(([path]) => (path === file
		? !isTestFile(path)
		: !isTestFile(path) && !path.includes("node_modules/")));

	return code.length === 0
		? undefined
		: code.map((each) => each.join("#")).toSorted().join(" ");
}

// The files whose tests are worth checking, the most doubtful first, and the tests a check found notice nothing. A
// module's inline tests come after: they're one test, which nearly any statement left out fails. What the last check
// couldn't try comes last. A verdict stands while its test's file is as it was; `versions` are the files' now, and one that's gone has none.
export function suspectsOf(runs: NoticedRun[], versions: ReadonlyMap<string, string>): { "suspects": Suspect[]; "drop": string[] } {
	const tests = new Map<string, { "runs": number; "failed": boolean; "versions": Set<string> }>();
	const verdicts = new Map<string, Verdict>();

	for (const run of runs.toSorted((one, other) => one.endedAt.localeCompare(other.endedAt))) {
		for (const verdict of run.noticed ?? []) {
			const file = fileOf(verdict.id);

			if (versions.has(file) && run.files[file] === versions.get(file)) {
				verdicts.set(verdict.id, verdict);
			}
		}

		for (const { id, outcome } of run.tests ?? []) {
			const test = tests.get(id) ?? { "runs": 0, "failed": false, "versions": new Set<string>() };
			const code = codeOf(run, fileOf(id));

			tests.set(id, test);

			if (outcome === "fail") {
				test.failed = true;
			} else if (outcome === "pass") {
				test.runs += 1;

				if (code !== undefined) {
					test.versions.add(code);
				}
			}
		}
	}

	const doubted = [...tests].filter(([id, test]) => !test.failed && test.runs > 0 && versions.has(fileOf(id)) && (!verdicts.has(id) || verdicts.get(id).unchecked !== undefined));

	return {
		"suspects": [...Map.groupBy(doubted, ([id]) => fileOf(id))].map(function([file, its]): Suspect {
			// (one test that can be tried is worth the check)
			const reasons = its.map(([id]) => (verdicts.get(id) ?? verdicts.get(`${file}#`))?.unchecked);

			return {
				"file": file,
				"tests": its.map(([id]) => id),
				"runs": Math.max(...its.map(([, test]) => test.runs)),
				"versions": Math.max(...its.map(([, test]) => test.versions.size)),
				...reasons.includes(undefined)
					? {}
					: { "unchecked": reasons[0] }
			};
		}).toSorted((one, other) => Number(one.unchecked !== undefined) - Number(other.unchecked !== undefined) || Number(isInline(one)) - Number(isInline(other)) || other.versions - one.versions || other.runs - one.runs || one.file.localeCompare(other.file)),
		"drop": [...verdicts.values()].filter((verdict) => verdict.noticed === undefined && verdict.unchecked === undefined).map((verdict) => verdict.id)
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	let at = 0;

	function ran(files: Record<string, string>, outcomes: Record<string, "pass" | "fail">, noticed?: Verdict[]): NoticedRun {
		at += 1;

		return {
			"files": files,
			"tests": Object.entries(outcomes).map(([id, outcome]) => ({ "id": id, "outcome": outcome })),
			"endedAt": new Date(at).toISOString(),
			"noticed": noticed
		} as unknown as NoticedRun;
	}

	const runs = [
		ran({ "add.test.ts": "t1", "add.ts": "a1" }, { "add.test.ts#adds": "pass", "add.test.ts#fails once": "fail" }),
		ran({ "add.test.ts": "t1", "add.ts": "a2" }, { "add.test.ts#adds": "pass", "add.test.ts#fails once": "pass" }),
		// (the terminal's say only the test file's version)
		ran({ "far.test.ts": "f1" }, { "far.test.ts#far": "pass" }),
		ran({ "far.test.ts": "f1" }, { "far.test.ts#far": "pass" }),
		ran({ "far.test.ts": "f1" }, { "far.test.ts#far": "pass" }),
		ran({ "one.ts": "o1" }, { "one.ts#": "pass" }),
		ran({ "gone.test.ts": "g1" }, { "gone.test.ts#gone": "pass" })
	];
	const now = new Map([["add.test.ts", "t1"], ["far.test.ts", "f1"], ["one.ts", "o1"]]);

	// What's been green over the most versions of its code comes first, then over the most runs, and a module's inline tests
	// last. One that has failed has shown it can, and a file that's gone isn't there to check.
	assert.deepEqual(suspectsOf(runs, now).suspects, [
		{ "file": "add.test.ts", "tests": ["add.test.ts#adds"], "runs": 2, "versions": 2 },
		{ "file": "far.test.ts", "tests": ["far.test.ts#far"], "runs": 3, "versions": 0 },
		{ "file": "one.ts", "tests": ["one.ts#"], "runs": 1, "versions": 1 }
	]);

	// A verdict settles a test until its file changes.
	runs.push(ran({ "add.test.ts": "t1", "one.ts": "o1" }, {}, [
		{ "id": "add.test.ts#adds", "tried": 3 },
		{ "id": "one.ts#", "tried": 1, "noticed": "one.ts:4" }
	]));
	assert.deepEqual(suspectsOf(runs, now).suspects.map((each) => each.file), ["far.test.ts"]);
	assert.deepEqual(suspectsOf(runs, now).drop, ["add.test.ts#adds"]);

	// One the check couldn't try is still doubted, after those it can.
	runs.push(ran({ "far.test.ts": "f1" }, {}, [{ "id": "far.test.ts#", "tried": 0, "unchecked": "It didn't end." }]));
	assert.deepEqual(suspectsOf(runs, now).suspects, [
		{ "file": "far.test.ts", "tests": ["far.test.ts#far"], "runs": 3, "versions": 0, "unchecked": "It didn't end." }
	]);
	assert.deepEqual(suspectsOf(runs, new Map([...now, ["add.test.ts", "t2"]])).suspects.map((each) => each.file), ["add.test.ts", "far.test.ts"]);
}
