import type { Logger } from "@brianjenkins94/util/logger";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { covers, ownersOf } from "./ownership";

export function testsOf(model: Model, feature: string, parent: Logger = log): string[] {
	using span = parent.span("backlog.evidence.tests", { "feature": feature });

	const entries = model.features[feature]["tests"] ?? [];

	return [
		...new Set([
			...entries.filter((entry) => isTestId(entry) && !entry.includes("*")),
			...claimedTests(model, entries),
			...unclaimedTests(model).get(feature) ?? []
		])
	];
}

// A file is a test file when its tests have titles: a module's inline tests (`<file>#`) test it, and it stays its feature's code.
export function isTestFile(model: Model, path: string) {
	return knownTests(model).testFiles.has(path);
}

export function claimedTests(model: Model, entries: string[]) {
	return knownTests(model).ids.filter((id) => entries.some((entry) => claimed(entry, id)));
}

function isTestId(entry: string) {
	return entry.includes("#");
}

function claimed(entry: string, id: string) {
	return matcherOf(entry)(id);
}

// (an entry's pattern made once, where it's matched against every test)
function matcherOf(entry: string): (id: string) => boolean {
	if (!isTestId(entry)) {
		return (id) => covers(entry, fileOf(id));
	}

	const pattern = new RegExp("^" + entry.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replaceAll("\\*", ".*") + "$", "u");

	return (id) => pattern.test(id);
}

function fileOf(id: string) {
	return id.slice(0, id.indexOf("#"));
}

// (a check asks of every file it links, so a model's tests are found once: nothing changes a model once it's loaded)
const knownByModel = new WeakMap<Model, { "ids": string[]; "testFiles": Set<string> }>();

function knownTests(model: Model) {
	let known = knownByModel.get(model);

	if (known === undefined) {
		const tracked = new Set(model.tracked);
		const ids = [
			...new Set(model.runs.flatMap((run) => (run["tests"] ?? []).map((test) => test.id)))
		].filter((id) => tracked.has(fileOf(id)));

		known = {
			"ids": ids,
			"testFiles": new Set(ids.filter((id) => id !== fileOf(id) + "#").map(fileOf))
		};
		knownByModel.set(model, known);
	}

	return known;
}

// (the tests no feature claims, by the features that own their files: found once a model, as each feature's tests are asked
// for by four checks)
const unclaimedByModel = new WeakMap<Model, Map<string, string[]>>();

function unclaimedTests(model: Model) {
	let unclaimed = unclaimedByModel.get(model);

	if (unclaimed === undefined) {
		const claims = Object.values(model.features).flatMap((each) => each["tests"] ?? []).map((claim) => matcherOf(claim));

		unclaimed = new Map();
		unclaimedByModel.set(model, unclaimed);

		for (const id of knownTests(model).ids.filter((each) => !claims.some((matches) => matches(each)))) {
			for (const owner of ownersOf(model, fileOf(id))) {
				unclaimed.set(owner, unclaimed.get(owner) ?? []);
				unclaimed.get(owner).push(id);
			}
		}
	}

	return unclaimed;
}

// (the tests that have passed, and each test's latest outcome, found once a model and once a set of runs: a check asks of
// every test, and runs don't change once they're loaded)
const passedByModel = new WeakMap<Model, Set<string>>();

export function hasPassed(model: Model, test: string): boolean {
	let passed = passedByModel.get(model);

	if (passed === undefined) {
		passed = new Set(model.runs.flatMap((run) => (run["tests"] ?? []).filter((ran) => ran.outcome === "pass").map((ran) => ran.id)));
		passedByModel.set(model, passed);
	}

	return passed.has(test);
}

type Outcome = NonNullable<RunEnvelope["tests"]>[number]["outcome"];

const latestByRuns = new WeakMap<RunEnvelope[], Map<string, Outcome>>();

export function latestOutcome(runs: RunEnvelope[], test: string) {
	let latest = latestByRuns.get(runs);

	if (latest === undefined) {
		const outcomes = runs.flatMap(function(run) {
			return (run["tests"] ?? []).filter((ran) => ran.outcome !== "todo").map((ran) => ({ "id": ran.id, "at": run.endedAt, "outcome": ran.outcome }));
		});

		// (in the order they ended, so a test's last is its latest)
		latest = new Map(outcomes.toSorted((earlier, later) => earlier.at.localeCompare(later.at)).map(({ id, outcome }) => [id, outcome]));
		latestByRuns.set(runs, latest);
	}

	return latest.get(test);
}

export function currentOutcome(model: Model, test: string) {
	return latestOutcome(model.current, test) ?? latestOutcome(model.runs, test) ?? "unknown";
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, later, runLines, withRepo } = await import("./repo");

	const { title, why, parent } = findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"];

	const unclaimed = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": {
			"title": title,
			"why": why,
			"parent": parent,
			"owns": ["src/find/selection.test.ts", "src/find/selection.ts"]
		},
		"src/find/selection.test.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines(later)
	};

	await withRepo(unclaimed, async function(repo) {
		assert.deepEqual(testsOf(await load(repo), "F-2"), later.tests.map((test) => test.id));
	});

	const byPath = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"tests": ["src/find/selection.test.ts"]
		},
		"src/find/selection.test.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines(later)
	};

	await withRepo(byPath, async function(repo) {
		assert.deepEqual(testsOf(await load(repo), "F-2"), later.tests.map((test) => test.id));
	});

	const byPattern = {
		...byPath,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...byPath[".backlog/features/F-2 - Replace-in-selection.json"],
			"tests": ["src/find/selection.test.ts#Replace in selection › *"]
		}
	};

	await withRepo(byPattern, async function(repo) {
		assert.deepEqual(testsOf(await load(repo), "F-2"), later.tests.map((test) => test.id));
	});

	await withRepo({
		...unclaimed,
		"src/find/selection.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines({
			...later,
			"tests": [
				...later.tests,
				{ "id": "src/find/selection.ts#", "outcome": "pass" }
			]
		})
	}, async function(repo) {
		assert.equal(isTestFile(await load(repo), "src/find/selection.ts"), false, "a module with inline tests is still code");
		assert.equal(isTestFile(await load(repo), "src/find/selection.test.ts"), true);
	});
}
