import type { Logger } from "@brianjenkins94/util/logger";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { covers, ownersOf } from "./ownership";

export function testsOf(model: Model, feature: string, parent: Logger = log): string[] {
	using span = parent.span("backlog.evidence.tests", { "feature": feature });

	const known = knownTests(model).ids;
	const entries = model.features[feature]["tests"] ?? [];
	const claims = Object.values(model.features).flatMap((each) => each["tests"] ?? []);

	const owned = known.filter((id) => !claims.some((claim) => claimed(claim, id)) && ownersOf(model, fileOf(id)).includes(feature));

	return [
		...new Set([
			...entries.filter((entry) => isTestId(entry) && !entry.includes("*")),
			...claimedTests(model, entries),
			...owned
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
	return isTestId(entry)
		? new RegExp("^" + entry.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replaceAll("\\*", ".*") + "$", "u").test(id)
		: covers(entry, fileOf(id));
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

export function hasPassed(model: Model, test: string): boolean {
	return model.runs.some(function(run) {
		return (run["tests"] ?? []).some((ran) => ran.outcome === "pass" && ran.id === test);
	});
}

export function latestOutcome(runs: RunEnvelope[], test: string) {
	const outcomes = runs.flatMap(function(run) {
		return (run["tests"] ?? []).filter((ran) => ran.id === test && ran.outcome !== "todo").map((ran) => ({ "at": run.endedAt, "outcome": ran.outcome }));
	});

	return outcomes.toSorted((earlier, later) => earlier.at.localeCompare(later.at)).at(-1)?.outcome;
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
