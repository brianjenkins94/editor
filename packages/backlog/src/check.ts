import type { Logger } from "@brianjenkins94/util/logger";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { accepted } from "./decisions";
import { claimedTests, currentOutcome, hasPassed, latestOutcome, testsOf } from "./evidence";
import { unusedExports } from "./exports";
import { ancestry, brokenLinks, cycles, misplaced } from "./links";
import { importedNeeds, importLoops } from "./needs";
import { filesIn, filesOwnedBy, isCode, liveArchives, outside, overlaps, ownersOf, unowned } from "./ownership";
import { collisions, gaps, malformedIds, misnamed, unformatted } from "./records";
import { unreached } from "./unreached";

export interface Problem {
	"rule": string;
	"key": string;
	"severity": "error" | "finding";
	"from": "backlog" | "silo";
	"features": string[];
	"message": string;
	"code"?: string;
	"decision"?: string;
	"acceptedBy"?: string;
}

export type State = "idea" | "untested" | "not started" | "under way" | "built" | "regressed";

export interface FeatureReport {
	"parent"?: string;
	"state": State;
	"parked": boolean;
	"ready": boolean;
	"questions": string[];
}

export interface Report {
	"problems": Problem[];
	"features": Record<string, FeatureReport>;
}

// (each feature's state found once a model: a check asks it of each feature, and again of each feature another needs)
const statesByModel = new WeakMap<Model, Map<string, State>>();

function stateOf(model: Model, feature: string, parent: Logger = log): State {
	let states = statesByModel.get(model);

	if (states === undefined) {
		states = new Map();
		statesByModel.set(model, states);
	}

	let state = states.get(feature);

	if (state === undefined) {
		state = stateIn(model, feature, parent);
		states.set(feature, state);
	}

	return state;
}

function stateIn(model: Model, feature: string, parent: Logger): State {
	const tests = testsOf(model, feature, parent);

	if (tests.length === 0 && filesOwnedBy(model, model.features[feature]).length === 0) {
		return "idea";
	}

	if (tests.length === 0 && filesOwnedBy(model, model.features[feature]).some((path) => isCode(model, path) && ownersOf(model, path).includes(feature))) {
		return "untested";
	}

	const passed = tests.filter((test) => hasPassed(model, test));

	if (tests.length > 0 && passed.length === 0) {
		return "not started";
	}

	if (passed.some((test) => currentOutcome(model, test) === "fail")) {
		return "regressed";
	}

	if (passed.length > 0 && passed.length < tests.length) {
		return "under way";
	}

	return "built";
}

// A need is done when it's built, or untested with what holds it said (its `untested`): neither has work left to wait on.
function isDone(model: Model, feature: string, parent: Logger) {
	const state = stateOf(model, feature, parent);

	return state === "built" || (state === "untested" && model.features[feature]["untested"] !== undefined);
}

function isReady(model: Model, feature: string, state: State, parent: Logger) {
	const needs = ancestry(model, feature).flatMap((id) => [
		...model.features[id]["needs"] ?? [],
		...importedNeeds(model, id, parent)
	]);

	return state !== "built" && needs.every((need) => model.features[need] !== undefined && isDone(model, need, parent));
}

function openQuestions(model: Model, feature: string) {
	const answered = Object.values(model.decisions).flatMap((decision) => decision["answers"] ?? []);

	return (model.features[feature]["questions"] ?? []).map((question) => feature + "#" + question.id).filter((key) => !answered.includes(key));
}

export function check(model: Model, parent: Logger = log): Report {
	using span = parent.span("backlog.check.check");

	const features: Record<string, FeatureReport> = Object.fromEntries(Object.keys(model.features).map(function(feature) {
		const parentFeature = model.features[feature]["parent"];
		const state = stateOf(model, feature, span);

		return [
			feature,
			{
				...parentFeature === undefined
					? {}
					: { "parent": parentFeature },
				"state": state,
				"parked": model.features[feature]["parked"] === true,
				"ready": isReady(model, feature, state, span),
				"questions": openQuestions(model, feature)
			}
		];
	}));

	const problems: Problem[] = [
		...model.problems,
		...gaps(model, "feature"),
		...gaps(model, "decision"),
		...collisions(model, "feature"),
		...collisions(model, "decision"),
		...malformedIds(model, "feature"),
		...malformedIds(model, "decision"),
		...misnamed(model, "feature"),
		...misnamed(model, "decision"),
		...unformatted(model, "feature"),
		...unformatted(model, "decision"),
		...brokenLinks(model),
		...cycles(model),
		...importLoops(model, span),
		...overlaps(model, span),
		...unowned(model, span),
		...unusedExports(model, span),
		...unreached(model, span),
		...outside(model, span),
		...misplaced(model, span),
		...liveArchives(model, span),
		...untestedWithoutReason(model, features),
		...unusedReasons(model, span),
		...expired(model),
		...staleOwns(model, features),
		...staleTests(model, features),
		...regressions(model, span)
	];

	return {
		"problems": accepted(model, [
			...problems,
			...unusedAccepts(model, problems)
		], span),
		"features": features
	};
}

function regressions(model: Model, parent: Logger): Problem[] {
	const owners = Object.keys(model.features).flatMap((id) => testsOf(model, id, parent).map((test) => [test, id] as const));
	const failed = [
		...new Set(owners.map(([test]) => test))
	].filter((test) => latestOutcome(model.current, test) === "fail" && hasPassed(model, test));

	return failed.map(function(test) {
		return {
			"rule": "test.regressed",
			"key": "test.regressed:" + test,
			"severity": "error",
			"from": "backlog",
			"features": owners.filter(([owned]) => owned === test).map(([, id]) => id),
			"message": test + " has passed before, but fails in this CI job's run."
		};
	});
}

function unusedAccepts(model: Model, problems: Problem[]): Problem[] {
	const findings = problems.filter((problem) => problem.severity === "finding").map((problem) => problem.key);

	return Object.entries(model.decisions).flatMap(function([id, decision]) {
		return (decision["accepts"] ?? []).filter((key) => !findings.includes(key)).map(function(key) {
			return {
				"rule": "accept.unused",
				"key": "accept.unused:" + id + ":" + key,
				"severity": "finding",
				"from": "backlog",
				"features": decision["features"] ?? [],
				"message": id + " accepts " + key + ", but no finding has that key. Remove it from " + id + "'s accepts."
			};
		});
	});
}

function finished(features: Record<string, FeatureReport>) {
	return Object.keys(features).filter((id) => features[id].state === "built" || features[id].state === "regressed");
}

function staleTests(model: Model, features: Record<string, FeatureReport>): Problem[] {
	return finished(features).flatMap(function(id) {
		return (model.features[id]["tests"] ?? []).filter((entry) => claimedTests(model, [entry]).length === 0).map(function(entry) {
			return {
				"rule": "stale.test",
				"key": "stale.test:" + id + ":" + entry,
				"severity": "finding",
				"from": "backlog",
				"features": [id],
				"message": id + " is " + features[id].state + ", but its tests entry " + entry + " matches no test. Remove it, or change it to match one."
			};
		});
	});
}

function staleOwns(model: Model, features: Record<string, FeatureReport>): Problem[] {
	return finished(features).flatMap(function(id) {
		return (model.features[id]["owns"] ?? []).flatMap(function(entry) {
			const isPackage = entry.startsWith("npm:");

			if (isPackage
				? model.packages.includes(entry)
				: filesIn(model, entry).length > 0) {
				return [];
			}

			const rule = isPackage
				? "stale.package"
				: "stale.path";

			return [
				{
					"rule": rule,
					"key": rule + ":" + id + ":" + entry,
					"severity": "finding",
					"from": "backlog",
					"features": [id],
					"message": id + " is " + features[id].state + ", but " + entry + ", which it owns, " + (isPackage
						? "is no longer a dependency"
						: "is gone") + ". Remove it from " + id + "'s owns."
				}
			];
		});
	});
}

function expired(model: Model): Problem[] {
	return Object.keys(model.features).filter((id) => model.features[id]["expires"] !== undefined && model.features[id]["expires"] < model.today).map(function(id) {
		return {
			"rule": "exp.expired",
			"key": "exp.expired:" + id,
			"severity": "error",
			"from": "backlog",
			"features": [id],
			"message": id + "'s experiment expired on " + model.features[id]["expires"] + ", so it may no longer go without tests. Write its tests, give an untested reason, or archive it."
		};
	});
}

function unusedReasons(model: Model, parent: Logger): Problem[] {
	return Object.keys(model.features).filter((id) => model.features[id]["untested"] !== undefined && testsOf(model, id, parent).length > 0).map(function(id) {
		return {
			"rule": "untested.unused",
			"key": "untested.unused:" + id,
			"severity": "finding",
			"from": "backlog",
			"features": [id],
			"message": id + " gives a reason it's untested, but it has tests. Remove its untested field."
		};
	});
}

function untestedWithoutReason(model: Model, features: Record<string, FeatureReport>): Problem[] {
	return Object.keys(features).filter((id) => features[id].state === "untested" && model.features[id]["untested"] === undefined && model.features[id]["expires"] === undefined).map(function(id) {
		return {
			"rule": "test.none",
			"key": "test.none:" + id,
			"severity": "error",
			"from": "backlog",
			"features": [id],
			"message": id + " owns code but has no tests. Write a test for it, or give a reason in its untested field."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const path = await import("node:path");
	const { load } = await import("./load");
	const { findAndReplace, kept, later, looped, nested, regularExpressions, run, runLines, unworded, withRepo } = await import("./repo");

	await withRepo(looped, async function(repo) {
		assert.deepEqual(check(await load(repo)).problems.map((problem) => problem.key), [
			"link.cycle:parent:F-1,F-2"
		]);
	});

	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(check(await load(repo)), {
			"problems": [],
			"features": {
				"F-1": {
					"state": "idea",
					"parked": false,
					"ready": true,
					"questions": []
				},
				"F-2": {
					"parent": "F-1",
					"state": "not started",
					"parked": false,
					"ready": true,
					"questions": []
				}
			}
		});
	});

	const panel = {
		...nested,
		"src/find/panel.ts": "export {};\n"
	};

	await withRepo(panel, async function(repo) {
		const report = check(await load(repo));

		assert.equal(report.features["F-1"].state, "untested");
		assert.deepEqual(unworded(report.problems), [
			{
				"rule": "test.none",
				"key": "test.none:F-1",
				"severity": "error",
				"from": "backlog",
				"features": ["F-1"]
			}
		]);
	});

	const excused = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"untested": "The selection is drawn by the browser, which tests can't see."
		}
	};

	await withRepo(excused, async function(repo) {
		assert.deepEqual(unworded(check(await load(repo)).problems), [
			{
				"rule": "untested.unused",
				"key": "untested.unused:F-2",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	const trial = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"expires": "2026-12-01"
		}
	};

	await withRepo(trial, async function(repo) {
		assert.deepEqual(unworded(check({
			...await load(repo),
			"today": "2026-12-02"
		}).problems), [
			{
				"rule": "exp.expired",
				"key": "exp.expired:F-1",
				"severity": "error",
				"from": "backlog",
				"features": ["F-1"]
			}
		]);
	});

	const gone = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"owns": ["src/find/selection.ts", "src/find/selection.test.ts"]
		},
		"src/find/selection.test.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines(run, later)
	};

	await withRepo(gone, async function(repo) {
		const report = check(await load(repo));

		assert.equal(report.features["F-2"].state, "built");
		assert.deepEqual(unworded(report.problems), [
			{
				"rule": "stale.path",
				"key": "stale.path:F-2:src/find/selection.ts",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	const dropped = {
		...gone,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...gone[".backlog/features/F-2 - Replace-in-selection.json"],
			"owns": ["src/find/selection.test.ts", "npm:ignore"]
		}
	};

	await withRepo(dropped, async function(repo) {
		assert.deepEqual(unworded(check(await load(repo)).problems), [
			{
				"rule": "stale.package",
				"key": "stale.package:F-2:npm:ignore",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	const needing = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"needs": ["F-3"]
		},
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": regularExpressions
	};

	await withRepo(needing, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, false);
	});

	await withRepo({
		...needing,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...regularExpressions,
			"owns": ["LICENSE"]
		},
		"LICENSE": "MIT License\n"
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, true);
	});

	// A need that's code with no test is done once its record says what holds it, and not before.
	const untested = {
		...needing,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...regularExpressions,
			"owns": ["src/find/regex.ts"]
		},
		"src/find/regex.ts": "export const pattern = /a/u;\n"
	};

	await withRepo(untested, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, false);
	});

	await withRepo({
		...untested,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...untested[".backlog/features/F-3 - Replace-with-a-regular-expression.json"],
			"untested": "It only hands a pattern to the panel, which find.spec holds."
		}
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, true);
	});

	// Code shows a need too: F-2's selection, importing F-3's pattern, waits on it with no need in F-2's record.
	await withRepo({
		...untested,
		".backlog/features/F-2 - Replace-in-selection.json": findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
		"src/find/selection.ts": "import { pattern } from \"./regex\";\n\nexport const found = pattern;\n"
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, false);
	});

	await withRepo({
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"needs": ["F-3"]
		},
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": regularExpressions
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].ready, false);
	});

	await withRepo({
		...findAndReplace,
		".backlog/decisions/D-2 - Keep-the-file-name.json": kept[".backlog/decisions/D-2 - Keep-the-file-name.json"]
	}, async function(repo) {
		assert.deepEqual(unworded(check(await load(repo)).problems), [
			{
				"rule": "accept.unused",
				"key": "accept.unused:D-2:record.filename:F-2",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	const { "src/find/panel.ts": panelFile, ...unwritten } = panel;

	await withRepo(unwritten, async function(repo) {
		assert.equal(check(await load(repo)).features["F-1"].state, "idea");
	});

	const licensed = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["LICENSE"]
		},
		"LICENSE": "MIT License\n"
	};

	await withRepo(licensed, async function(repo) {
		assert.equal(check(await load(repo)).features["F-1"].state, "built");
	});

	await withRepo({
		...findAndReplace,
		".silo/runs/ada.jsonl": runLines(run)
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].state, "under way");
	});

	await withRepo({
		...findAndReplace,
		".silo/runs/ada.jsonl": runLines(run, later)
	}, async function(repo) {
		const report = check(await load(repo));

		assert.equal(report.features["F-2"].state, "built");
		assert.deepEqual(report.problems.map((problem) => problem.message), [
			"F-2 is built, but src/find/selection.ts, which it owns, is gone. Remove it from F-2's owns.",
			"F-2 is built, but its tests entry src/find/selection.test.ts#Replace in selection › replaces only the selected text matches no test. Remove it, or change it to match one.",
			"F-2 is built, but its tests entry src/find/selection.test.ts#Replace in selection › keeps the selection after replacing matches no test. Remove it, or change it to match one."
		]);
	});

	const latest = {
		...run,
		"id": "9a4e1b7c-2f5d-4c8a-b3e6-7d0f1a2c5e98",
		"endedAt": "2026-12-02T12:00:00.000Z",
		"tests": [
			{ "id": "src/find/selection.test.ts#Replace in selection › replaces only the selected text", "outcome": "fail" }
		]
	};

	await withRepo({
		...findAndReplace,
		".silo/runs/ada.jsonl": runLines(run, later, latest)
	}, async function(repo) {
		assert.equal(check(await load(repo)).features["F-2"].state, "regressed");
	});

	await withRepo({
		...findAndReplace,
		".silo/runs/ada.jsonl": runLines(run, later),
		"ci.jsonl": runLines(latest)
	}, async function(repo) {
		const report = check(await load(repo, {
			"runs": [
				path.join(repo, "ci.jsonl")
			]
		}));

		assert.equal(report.features["F-2"].state, "regressed");
		assert.deepEqual(unworded(report.problems.filter((problem) => problem.rule === "test.regressed")), [
			{
				"rule": "test.regressed",
				"key": "test.regressed:src/find/selection.test.ts#Replace in selection › replaces only the selected text",
				"severity": "error",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});
}
