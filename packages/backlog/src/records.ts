import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { pathOf } from "./load";

export interface Feature {
	"title": string;
	"why": string | string[];
	"parent"?: string;
	"owns"?: string[];
	"ways"?: string[];
	"tests"?: string[];
	"needs"?: string[];
	"questions"?: { "id": string; "text": string }[];
	"parked"?: boolean;
	"expires"?: string;
	"untested"?: string;
	"went"?: string;
}

export interface Decision {
	"title": string;
	"features"?: string[];
	"answers"?: string[];
	"accepts"?: string[];
	"supersedes"?: string[];
	"context"?: string | string[];
	"decision"?: string | string[];
	"consequences"?: string | string[];
	"alternatives"?: string | string[];
}

export type Kind = "feature" | "decision";

function numberOf(model: Model, kind: Kind, id: string) {
	return Number(id.slice(model.config.prefixes[kind].length + 1));
}

function canonicalId(model: Model, kind: Kind, id: string) {
	return model.config.prefixes[kind] + "-" + numberOf(model, kind, id);
}

function parsedFiles(model: Model, kind: Kind) {
	return model.files.filter((file) => file.kind === kind && file["record"] !== undefined);
}

function numbersOf(model: Model, kind: Kind) {
	return model.files.filter((file) => file.kind === kind).map((file) => numberOf(model, kind, file.id));
}

export function nextId(model: Model, kind: Kind, parent: Logger = log): string {
	using span = parent.span("backlog.records.next", { "kind": kind });

	return model.config.prefixes[kind] + "-" + (Math.max(0, ...numbersOf(model, kind)) + 1);
}

export function gaps(model: Model, kind: Kind): Problem[] {
	const numbers = numbersOf(model, kind);
	const problems: Problem[] = [];

	for (let number = 1; number < Math.max(0, ...numbers); number += 1) {
		if (!numbers.includes(number)) {
			const id = model.config.prefixes[kind] + "-" + number;

			problems.push({
				"rule": "id.gap",
				"key": "id.gap:" + id,
				"severity": "error",
				"from": "backlog",
				"features": [],
				"message": id + " belongs to no record. Archive a record instead of deleting it, so its number stays taken."
			});
		}
	}

	return problems;
}

export function collisions(model: Model, kind: Kind): Problem[] {
	const byId = Object.groupBy(model.files.filter((file) => file.kind === kind), (file) => canonicalId(model, kind, file.id));

	return Object.entries(byId).filter(([, files]) => files.length > 1).map(function([id, files]) {
		const names = files.map((file) => file.name).toSorted();

		return {
			"rule": "id.collision",
			"key": "id.collision:" + id,
			"severity": "error",
			"from": "backlog",
			"features": kind === "feature"
				? [id]
				: [],
			"message": id + " is the ID of " + names.length + " records, " + names.join(" and ") + ". Give the later one the next free ID, " + nextId(model, kind) + "."
		};
	});
}

export function malformedIds(model: Model, kind: Kind): Problem[] {
	const prefix = model.config.prefixes[kind];

	return model.files.filter((file) => file.kind === kind && !new RegExp("^" + prefix + "-[1-9][0-9]*$", "u").test(file.id)).map(function(file) {
		return {
			"rule": "id.format",
			"key": "id.format:" + pathOf(file),
			"severity": "error",
			"from": "backlog",
			"features": [],
			"message": file.name + " doesn't start with an ID like " + canonicalId(model, kind, file.id) + ": the prefix " + prefix + ", a hyphen, then a number with no leading zeros."
		};
	});
}

export function fileTitleOf(title: string) {
	return title.replaceAll(/[\\/:*?"<>| ]+/gu, "-");
}

export function misnamed(model: Model, kind: Kind): Problem[] {
	return parsedFiles(model, kind).flatMap(function(file) {
		const named = file.name.slice(file.id.length + " - ".length, -".json".length);
		const { title } = file["record"];
		const titled = fileTitleOf(title);

		if (named === titled) {
			return [];
		}

		return [
			{
				"rule": "record.filename",
				"key": "record.filename:" + file.id,
				"severity": "finding",
				"from": "backlog",
				"features": kind === "feature"
					? [file.id]
					: [],
				"message": file.id + "'s title is " + title + ", but its file is named for " + named + ". Rename it to " + file.id + " - " + titled + ".json."
			}
		];
	});
}

const order: { "feature": (keyof Feature)[]; "decision": (keyof Decision)[] } = {
	"feature": [
		"title",
		"why",
		"parent",
		"owns",
		"ways",
		"tests",
		"needs",
		"questions",
		"parked",
		"expires",
		"untested",
		"went"
	],
	"decision": [
		"title",
		"features",
		"answers",
		"accepts",
		"supersedes",
		"context",
		"decision",
		"consequences",
		"alternatives"
	]
};

export function format(record: Feature | Decision, kind: Kind, parent: Logger = log): string {
	using span = parent.span("backlog.records.format", { "kind": kind });

	return JSON.stringify(Object.fromEntries(order[kind].map((key) => [key, record[key]])), undefined, 2) + "\n";
}

export function unformatted(model: Model, kind: Kind): Problem[] {
	return parsedFiles(model, kind).filter((file) => file.text !== format(file["record"], kind)).map(function(file) {
		return {
			"rule": "record.format",
			"key": "record.format:" + pathOf(file),
			"severity": "finding",
			"from": "backlog",
			"features": kind === "feature"
				? [file.id]
				: [],
			"message": file.name + " isn't in canonical form: 2-space indents, keys in schema order, and a trailing newline."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, regularExpressions, retitled, withRepo } = await import("./repo");

	await withRepo(findAndReplace, async function(repo) {
		const model = await load(repo);

		assert.equal(nextId(model, "feature"), "F-3");
		assert.equal(nextId(model, "decision"), "D-2");

		assert.equal(format(model.features["F-2"], "feature"), JSON.stringify(findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"], undefined, 2) + "\n");

		assert.equal(format({
			"decision": "One replace-all is one undo step, across every file it changed.",
			"answers": ["F-1#undo-scope"],
			"features": ["F-1"],
			"title": "Replace-all is a single undo step"
		}, "decision"), JSON.stringify(findAndReplace[".backlog/decisions/D-1 - Replace-all-is-a-single-undo-step.json"], undefined, 2) + "\n");
	});

	await withRepo({
		...findAndReplace,
		".backlog/features/F-3 - Hub-request-reply.json": {
			"title": "Hub request/reply",
			"why": "A view asks the hub and waits for its answer."
		}
	}, async function(repo) {
		assert.deepEqual(misnamed(await load(repo), "feature"), []);
	});

	const skipped = {
		...findAndReplace,
		".backlog/features/F-4 - Replace-with-a-regular-expression.json": regularExpressions
	};

	await withRepo(skipped, async function(repo) {
		assert.deepEqual(gaps(await load(repo), "feature"), [
			{
				"rule": "id.gap",
				"key": "id.gap:F-3",
				"severity": "error",
				"from": "backlog",
				"features": [],
				"message": "F-3 belongs to no record. Archive a record instead of deleting it, so its number stays taken."
			}
		]);
	});

	const collided = {
		...findAndReplace,
		".backlog/features/F-02 - Replace-all.json": {
			"title": "Replace all",
			"why": "Replace every match at once."
		}
	};

	await withRepo(collided, async function(repo) {
		assert.deepEqual(collisions(await load(repo), "feature"), [
			{
				"rule": "id.collision",
				"key": "id.collision:F-2",
				"severity": "error",
				"from": "backlog",
				"features": ["F-2"],
				"message": "F-2 is the ID of 2 records, F-02 - Replace-all.json and F-2 - Replace-in-selection.json. Give the later one the next free ID, F-3."
			}
		]);

		assert.deepEqual(malformedIds(await load(repo), "feature"), [
			{
				"rule": "id.format",
				"key": "id.format:.backlog/features/F-02 - Replace-all.json",
				"severity": "error",
				"from": "backlog",
				"features": [],
				"message": "F-02 - Replace-all.json doesn't start with an ID like F-2: the prefix F, a hyphen, then a number with no leading zeros."
			}
		]);
	});

	const lowercase = {
		...findAndReplace,
		".backlog/features/f-3 - Replace-with-a-regular-expression.json": regularExpressions
	};

	await withRepo(lowercase, async function(repo) {
		assert.deepEqual(malformedIds(await load(repo), "feature").map((problem) => problem.key), [
			"id.format:.backlog/features/f-3 - Replace-with-a-regular-expression.json"
		]);
	});

	await withRepo(retitled, async function(repo) {
		assert.deepEqual(misnamed(await load(repo), "feature"), [
			{
				"rule": "record.filename",
				"key": "record.filename:F-2",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"],
				"message": "F-2's title is Replace within the selection, but its file is named for Replace-in-selection. Rename it to F-2 - Replace-within-the-selection.json."
			}
		]);
	});

	const tabbed = {
		...findAndReplace,
		".backlog/features/F-2 - Replace-in-selection.json": JSON.stringify(findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"], undefined, "\t") + "\n"
	};

	await withRepo(tabbed, async function(repo) {
		assert.deepEqual(unformatted(await load(repo), "feature"), [
			{
				"rule": "record.format",
				"key": "record.format:.backlog/features/F-2 - Replace-in-selection.json",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"],
				"message": "F-2 - Replace-in-selection.json isn't in canonical form: 2-space indents, keys in schema order, and a trailing newline."
			}
		]);
	});
}
