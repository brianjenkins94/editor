import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import type { Feature } from "./records";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { isTestFile, testsOf } from "./evidence";
import { ownersOf } from "./ownership";

interface Link {
	"from": string;
	"field": string;
	"to": string;
	"names": "live feature" | "feature" | "question" | "decision";
}

function linksFrom(from: string, field: string, names: Link["names"], values: string[] = []): Link[] {
	return values.map((to) => ({
		"from": from,
		"field": field,
		"to": to,
		"names": names
	}));
}

function linked(feature: Feature, field: "parent" | "needs"): string[] {
	return [feature[field]].flat().filter((id) => id !== undefined);
}

export function ancestry(model: Pick<Model, "features">, feature: string) {
	const line = [];

	for (let id = feature; model.features[id] !== undefined && !line.includes(id); id = model.features[id]["parent"]) {
		line.push(id);
	}

	return line;
}

export function brokenLinks(model: Model): Problem[] {
	const links = [
		...Object.entries(model.features).flatMap(([id, feature]) => [
			...linksFrom(id, "parent", "live feature", linked(feature, "parent")),
			...linksFrom(id, "needs", "feature", linked(feature, "needs"))
		]),
		...Object.entries(model.decisions).flatMap(([id, decision]) => [
			...linksFrom(id, "features", "feature", decision["features"]),
			...linksFrom(id, "answers", "question", decision["answers"]),
			...linksFrom(id, "supersedes", "decision", decision["supersedes"])
		])
	];

	const features = {
		...model.features,
		...model.archive.features
	};

	const known = {
		"live feature": Object.keys(model.features),
		"feature": Object.keys(features),
		"question": Object.entries(features).flatMap(([id, feature]) => (feature["questions"] ?? []).map((question) => id + "#" + question.id)),
		"decision": Object.keys({
			...model.decisions,
			...model.archive.decisions
		})
	};

	return links.filter((link) => !known[link.names].includes(link.to)).map(function(link) {
		return {
			"rule": "link.broken",
			"key": "link.broken:" + link.from + ":" + link.field + ":" + link.to,
			"severity": "error",
			"from": "backlog",
			"features": model.features[link.from] === undefined
				? []
				: [link.from],
			"message": link.from + "'s " + link.field + " is " + link.to + ", which isn't a " + link.names + "."
		};
	});
}

function leadsToItself(model: Model, start: string, field: "parent" | "needs"): boolean {
	const met = new Set([start]);

	for (const id of met) {
		for (const next of linked(model.features[id], field)) {
			if (next === start) {
				return true;
			}

			if (model.features[next] !== undefined) {
				met.add(next);
			}
		}
	}

	return false;
}

function loopsAlong(model: Model, field: "parent" | "needs"): Problem[] {
	const loops: Record<string, string[]> = {};

	// (every way from a feature is walked only where one leads back)
	for (const start of Object.keys(model.features).filter((id) => leadsToItself(model, id, field))) {
		(function walk(path: string[]) {
			for (const next of linked(model.features[path.at(-1)], field)) {
				if (next === start) {
					loops[path.toSorted().join(",")] ??= [...path, start];
				} else if (model.features[next] !== undefined && !path.includes(next)) {
					walk([...path, next]);
				}
			}
		})([start]);
	}

	return Object.entries(loops).map(function([ids, loop]) {
		return {
			"rule": "link.cycle",
			"key": "link.cycle:" + field + ":" + ids,
			"severity": "error",
			"from": "backlog",
			"features": loop.slice(0, -1),
			"message": loop[0] + "'s " + field + " leads back to itself: " + loop.join(" → ") + "."
		};
	});
}

export function cycles(model: Model): Problem[] {
	return [
		...loopsAlong(model, "parent"),
		...loopsAlong(model, "needs")
	];
}

const RARE = 0.03;

const FEW = 20;

function related(model: Model, one: string, other: string) {
	return ancestry(model, one).includes(other) || ancestry(model, other).includes(one);
}

export function misplaced(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.links.misplaced");

	const record = model.reach;

	if (record === undefined) {
		return [];
	}

	const tests = Object.fromEntries(Object.keys(model.features).map((feature) => [
		feature,
		testsOf(model, feature, span)
	]));
	// What isn't a test is a way in the editor kept as it was used (`command|editor.spec.run`): its registering file's owner's.
	const claiming = new Map<string, string[]>();

	for (const [feature, ids] of Object.entries(tests)) {
		for (const id of ids) {
			claiming.set(id, [
				...claiming.get(id) ?? [],
				feature
			]);
		}
	}

	const featuresOf = record.tests.map((test) => (isTestFile(model, test.file)
		? claiming.get(test.file + "#" + test.name) ?? []
		: ownersOf(model, test.file)));
	const limit = Math.max(1, Math.ceil(new Set(featuresOf.flat()).size * RARE));
	const ran: Record<string, Record<string, number>> = {};
	// (by the list of tests that reached them, which statements share: load.ts)
	const usersOf = new Map<number[], Set<string>>();

	for (const [file, statements] of Object.entries(record.files)) {
		const owners = isTestFile(model, file)
			? []
			: ownersOf(model, file);

		for (const tested of owners.length === 0
			? []
			: Object.values(statements)) {
			const users = usersOf.get(tested) ?? new Set(tested.flatMap((index) => featuresOf[index] ?? []));

			usersOf.set(tested, users);

			for (const user of users.size > limit
				? []
				: users) {
				for (const owner of owners) {
					ran[user] ??= {};
					ran[user][owner] = (ran[user][owner] ?? 0) + 1;
				}
			}
		}
	}

	return Object.entries(ran).flatMap(function([feature, byOwner]) {
		const own = Object.entries(byOwner).filter(([owner]) => related(model, feature, owner)).reduce((sum, [, statements]) => sum + statements, 0);
		const others = Object.entries(byOwner).filter(([owner]) => !related(model, feature, owner)).toSorted(([one, many], [other, more]) => more - many || one.localeCompare(other));
		const [most, statements] = others[0] ?? [];

		if (own + others.reduce((sum, [, count]) => sum + count, 0) < FEW || most === undefined || statements <= own) {
			return [];
		}

		return [
			{
				"rule": "tree.misplaced",
				"key": "tree.misplaced:" + feature,
				"severity": "finding",
				"from": "backlog",
				"features": [feature, most],
				"message": feature + "'s tests and ways in ran more of " + most + "'s code than of its own line's: " + String(statements) + " statements few features ran, to " + String(own) + ". Test what " + feature + " does with its own code, or make it part of " + most + "'s line."
			}
		];
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, looped, nested, reachedBy, runLines, unworded, withRepo } = await import("./repo");

	// (a test that reached that many statements of each file)
	const reaching = (files: Record<string, number>, ran?: { "file": string; "name": string }) => ({
		...nested,
		".backlog/features/F-3 - Tabs.json": {
			"title": "Tabs",
			"why": "Open files side by side.",
			"owns": ["src/tabs.ts", "src/tabs.test.ts"]
		},
		"src/tabs.test.ts": "",
		".silo/runs/ada.jsonl": runLines({
			"type": "run",
			"id": "9a1f",
			"user": "ada",
			"endedAt": "2026-12-03T10:00:00.000Z",
			"tests": [
				{ "id": "src/tabs.test.ts#Tabs › opens a file beside", "outcome": "pass" }
			]
		}),
		...reachedBy(files, ran)
	});
	const toFind = "F-3's tests and ways in ran more of F-1's code than of its own line's: 25 statements few features ran, to 5. Test what F-3 does with its own code, or make it part of F-1's line.";

	await withRepo(reaching({ "src/find/panel.ts": 25, "src/tabs.ts": 5 }), async function(repo) {
		assert.deepEqual(misplaced(await load(repo)).map((problem) => problem.message), [toFind]);
	});

	// A way in the editor kept as it was used counts for the feature that owns the file registering it, as a test does.
	await withRepo(reaching({ "src/find/panel.ts": 25, "src/tabs.ts": 5 }, { "file": "src/tabs.ts", "name": "command|tabs.split" }), async function(repo) {
		assert.deepEqual(misplaced(await load(repo)).map((problem) => problem.message), [toFind]);
	});

	await withRepo(reaching({ "src/find/panel.ts": 10, "src/tabs.ts": 15 }), async function(repo) {
		assert.deepEqual(misplaced(await load(repo)), []);
	});

	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(brokenLinks(await load(repo)), []);
		assert.deepEqual(cycles(await load(repo)), []);
	});

	const { ".backlog/features/F-1 - Find-and-replace.json": findAndReplaceRecord, ...rest } = findAndReplace;

	const orphaned = {
		...rest,
		".backlog/archive/features/F-1 - Find-and-replace.json": {
			...findAndReplaceRecord,
			"went": "Dropped: find and replace moved into the command palette."
		}
	};

	await withRepo(orphaned, async function(repo) {
		assert.deepEqual(unworded(brokenLinks(await load(repo))), [
			{
				"rule": "link.broken",
				"key": "link.broken:F-2:parent:F-1",
				"severity": "error",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	await withRepo(looped, async function(repo) {
		assert.deepEqual(unworded(cycles(await load(repo))), [
			{
				"rule": "link.cycle",
				"key": "link.cycle:parent:F-1,F-2",
				"severity": "error",
				"from": "backlog",
				"features": ["F-1", "F-2"]
			}
		]);
	});

	const needy = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"needs": ["F-2"]
		},
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"needs": ["F-1"]
		}
	};

	await withRepo(needy, async function(repo) {
		assert.deepEqual(cycles(await load(repo)).map((problem) => problem.key), [
			"link.cycle:needs:F-1,F-2"
		]);
	});

	const dangling = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"needs": ["F-8"]
		},
		".backlog/features/F-2 - Replace-in-selection.json": {
			...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
			"parent": "F-9"
		},
		".backlog/decisions/D-1 - Replace-all-is-a-single-undo-step.json": {
			...findAndReplace[".backlog/decisions/D-1 - Replace-all-is-a-single-undo-step.json"],
			"features": ["F-1", "F-7"],
			"answers": ["F-1#undo-order"],
			"supersedes": ["D-3"]
		}
	};

	await withRepo(dangling, async function(repo) {
		const problems = brokenLinks(await load(repo));

		assert.deepEqual(problems.map((problem) => problem.key), [
			"link.broken:F-1:needs:F-8",
			"link.broken:F-2:parent:F-9",
			"link.broken:D-1:features:F-7",
			"link.broken:D-1:answers:F-1#undo-order",
			"link.broken:D-1:supersedes:D-3"
		]);

		assert.deepEqual(unworded(problems[1]), {
			"rule": "link.broken",
			"key": "link.broken:F-2:parent:F-9",
			"severity": "error",
			"from": "backlog",
			"features": ["F-2"]
		});
	});
}
