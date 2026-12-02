import type { Problem } from "./check";
import type { Model } from "./load";
import type { Feature } from "./records";
import { isEntry } from "@brianjenkins94/util/env";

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

export function ancestry(model: Model, feature: string) {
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

function loopsAlong(model: Model, field: "parent" | "needs"): Problem[] {
	const loops: Record<string, string[]> = {};

	for (const start of Object.keys(model.features)) {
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

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, looped, withRepo } = await import("./repo");

	await withRepo(findAndReplace, function(repo) {
		assert.deepEqual(brokenLinks(load(repo)), []);
		assert.deepEqual(cycles(load(repo)), []);
	});

	const { ".backlog/features/F-1 - Find-and-replace.json": findAndReplaceRecord, ...rest } = findAndReplace;

	const orphaned = {
		...rest,
		".backlog/archive/features/F-1 - Find-and-replace.json": {
			...findAndReplaceRecord,
			"went": "Dropped: find and replace moved into the command palette."
		}
	};

	await withRepo(orphaned, function(repo) {
		assert.deepEqual(brokenLinks(load(repo)), [
			{
				"rule": "link.broken",
				"key": "link.broken:F-2:parent:F-1",
				"severity": "error",
				"from": "backlog",
				"features": ["F-2"],
				"message": "F-2's parent is F-1, which isn't a live feature."
			}
		]);
	});

	await withRepo(looped, function(repo) {
		assert.deepEqual(cycles(load(repo)), [
			{
				"rule": "link.cycle",
				"key": "link.cycle:parent:F-1,F-2",
				"severity": "error",
				"from": "backlog",
				"features": ["F-1", "F-2"],
				"message": "F-1's parent leads back to itself: F-1 → F-2 → F-1."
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

	await withRepo(needy, function(repo) {
		assert.deepEqual(cycles(load(repo)).map((problem) => problem.key), [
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

	await withRepo(dangling, function(repo) {
		const problems = brokenLinks(load(repo));

		assert.deepEqual(problems.map((problem) => problem.key), [
			"link.broken:F-1:needs:F-8",
			"link.broken:F-2:parent:F-9",
			"link.broken:D-1:features:F-7",
			"link.broken:D-1:answers:F-1#undo-order",
			"link.broken:D-1:supersedes:D-3"
		]);

		assert.deepEqual(problems[1], {
			"rule": "link.broken",
			"key": "link.broken:F-2:parent:F-9",
			"severity": "error",
			"from": "backlog",
			"features": ["F-2"],
			"message": "F-2's parent is F-9, which isn't a live feature."
		});
	});
}
