import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import type { Feature } from "./records";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { claimedTests, isTestFile } from "./evidence";
import { ancestry } from "./links";

export function isCode(model: Model, path: string) {
	return (model.config["code"] ?? [
		".cjs",
		".js",
		".jsx",
		".mjs",
		".ts",
		".tsx"
	]).some((extension) => path.endsWith(extension));
}

export function covers(entry: string, path: string) {
	return entry === path || (entry.endsWith("/") && path.startsWith(entry));
}

// The entries that cover a path: itself, and each folder it's in.
function placesOf(path: string): string[] {
	return [
		path,
		...[
			...path.matchAll(/\//gu)
		].map(({ index }) => path.slice(0, index + 1))
	];
}

// (what's asked of every path or every entry is found once a model, by place: a check asks again and again, and a model
// doesn't change once it's loaded)
const filesByModel = new WeakMap<object, Map<string, string[]>>();

// The repository's files an entry covers.
export function filesIn(model: Pick<Model, "tracked">, entry: string): string[] {
	let files = filesByModel.get(model);

	if (files === undefined) {
		files = new Map();
		filesByModel.set(model, files);

		for (const path of model.tracked) {
			for (const place of placesOf(path)) {
				files.set(place, files.get(place) ?? []);
				files.get(place).push(path);
			}
		}
	}

	return files.get(entry) ?? [];
}

export function filesOwnedBy(model: Model, feature: Feature) {
	return [
		...new Set((feature["owns"] ?? []).flatMap((entry) => filesIn(model, entry)))
	];
}

function nearest(model: Pick<Model, "features">, owners: string[]) {
	return owners.filter((owner) => !owners.some((other) => other !== owner && ancestry(model, other).includes(owner)));
}

const ownersByModel = new WeakMap<object, { "claiming": Map<string, Set<string>>; "owners": Map<string, string[]> }>();

export function ownersOf(model: Pick<Model, "features">, path: string): string[] {
	let known = ownersByModel.get(model);

	if (known === undefined) {
		known = {
			"claiming": new Map(),
			"owners": new Map()
		};
		ownersByModel.set(model, known);

		for (const [feature, { owns = [] }] of Object.entries(model.features)) {
			for (const entry of owns) {
				known.claiming.set(entry, (known.claiming.get(entry) ?? new Set()).add(feature));
			}
		}
	}

	const { claiming, owners } = known;
	let found = owners.get(path);

	if (found === undefined) {
		const claimants = new Set(placesOf(path).flatMap((place) => [
			...claiming.get(place) ?? []
		]));

		found = nearest(model, claimants.size < 2
			? [...claimants]
			: Object.keys(model.features).filter((feature) => claimants.has(feature)));
		owners.set(path, found);
	}

	return found;
}

function owned(model: Model, parent: Logger) {
	return [
		...model.tracked.filter((path) => !path.startsWith(".backlog/") && !path.startsWith(".silo/")),
		...model.packages
	].map((path) => [
		path,
		ownersOf(model, path)
	] as const);
}

export function overlaps(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.ownership.overlaps");

	return owned(model, span).filter(([, owners]) => owners.length > 1).map(function([path, owners]) {
		return {
			"rule": "own.overlap",
			"key": "own.overlap:" + path,
			"severity": "finding",
			"from": "backlog",
			"features": owners,
			"message": path + " is owned by " + owners.join(" and ") + ", and neither is part of the other. Give it to one of them, or make one the other's parent."
		};
	});
}

export function unowned(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.ownership.unowned");

	return owned(model, span).filter(([, owners]) => owners.length === 0).map(function([path]) {
		return {
			"rule": "own.unowned",
			"key": "own.unowned:" + path,
			"severity": "error",
			"from": "backlog",
			"features": [],
			"message": "No live feature owns " + path + ". Add it" + (path.startsWith("npm:")
				? ""
				: ", or a folder it's in,") + " to a feature's owns."
		};
	});
}

function folderOf(entry: string) {
	return entry.slice(0, entry.lastIndexOf("/") + 1);
}

function shared(folder: string, other: string) {
	let length = 0;

	while (length < folder.length && folder[length] === other[length]) {
		length += 1;
	}

	return folderOf(folder.slice(0, length));
}

// (a package, npm:eslint, is in no folder: neither the parent's home nor outside it)
function isPackage(entry: string) {
	return entry.startsWith("npm:");
}

function homeOf(model: Model, owns: string[]) {
	const folders = owns.filter((entry) => !isTestFile(model, entry) && !isPackage(entry)).map(folderOf);

	return folders.reduce(shared, folders[0] ?? "");
}

export function outside(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.ownership.outside");

	return Object.entries(model.features).filter(([, feature]) => feature["parent"] !== undefined).flatMap(function([id, feature]) {
		const home = homeOf(model, model.features[feature["parent"]]?.["owns"] ?? []);

		return (feature["owns"] ?? []).filter((entry) => !isPackage(entry) && !entry.startsWith(home)).map(function(entry) {
			return {
				"rule": "tree.outside",
				"key": "tree.outside:" + id + ":" + entry,
				"severity": "finding",
				"from": "backlog",
				"features": [id],
				"message": id + " owns " + entry + ", which is outside " + home + ", the home of its parent " + feature["parent"] + ". Move the file, or give it to a feature whose home it's in."
			};
		});
	});
}

export function liveArchives(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.ownership.archives");

	return Object.entries(model.archive.features).map(([id, feature]) => [
		id,
		filesOwnedBy(model, feature),
		claimedTests(model, feature["tests"] ?? [])
	] as const).filter(([, files, tests]) => files.length + tests.length > 0).map(function([id, files, tests]) {
		const still = [
			...files.length > 0
				? ["owns " + files.join(", ")]
				: [],
			...tests.length > 0
				? ["claims " + tests.join(", ")]
				: []
		];

		const them = files.length + tests.length === 1
			? "it"
			: "them";

		return {
			"rule": "archive.live",
			"key": "archive.live:" + id,
			"severity": "error",
			"from": "backlog",
			"features": [id],
			"message": id + " is archived, but it still " + still.join(" and ") + ". Give " + them + " to a live feature, or delete " + them + "."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, later, nested, regularExpressions, runLines, unworded, withRepo } = await import("./repo");

	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(ownersOf(await load(repo), "src/find/selection.ts"), ["F-2"]);
	});

	await withRepo(nested, async function(repo) {
		const model = await load(repo);

		assert.deepEqual(ownersOf(model, "src/find/selection.ts"), ["F-2"]);
		assert.deepEqual(ownersOf(model, "src/find/panel.ts"), ["F-1"]);
		assert.deepEqual(ownersOf(model, "src/tabs.ts"), []);
	});

	const overlapping = {
		...findAndReplace,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...regularExpressions,
			"owns": ["src/find/"]
		},
		"src/find/selection.ts": "export {};\n"
	};

	await withRepo(overlapping, async function(repo) {
		assert.deepEqual(unworded(overlaps(await load(repo))), [
			{
				"rule": "own.overlap",
				"key": "own.overlap:src/find/selection.ts",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2", "F-3"]
			}
		]);
	});

	const stray = {
		...findAndReplace,
		"src/find/selection.ts": "export {};\n",
		"src/tabs.ts": "export {};\n",
		".silo/notes/src/tabs.ts.json": "[]\n"
	};

	await withRepo(stray, async function(repo) {
		assert.deepEqual(unworded(unowned(await load(repo))), [
			{
				"rule": "own.unowned",
				"key": "own.unowned:src/tabs.ts",
				"severity": "error",
				"from": "backlog",
				"features": []
			}
		]);
	});

	const packaged = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["package.json", "npm:ignore"]
		},
		"package.json": {
			"name": "editor",
			"dependencies": { "ignore": "latest" },
			"devDependencies": { "isomorphic-git": "latest" }
		}
	};

	await withRepo(packaged, async function(repo) {
		assert.deepEqual(unworded(unowned(await load(repo))), [
			{
				"rule": "own.unowned",
				"key": "own.unowned:npm:isomorphic-git",
				"severity": "error",
				"from": "backlog",
				"features": []
			}
		]);
	});

	// (a package either owns is in no folder: F-1's doesn't move its home, and F-2's isn't outside it)
	const strayed = {
		...nested,
		".backlog/features/F-1 - Find-and-replace.json": {
			...nested[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": [...nested[".backlog/features/F-1 - Find-and-replace.json"]["owns"], "npm:escape-string-regexp"]
		},
		".backlog/features/F-2 - Replace-in-selection.json": {
			...nested[".backlog/features/F-2 - Replace-in-selection.json"],
			"owns": ["src/find/selection.ts", "src/tabs.ts", "npm:ignore"]
		}
	};

	await withRepo(strayed, async function(repo) {
		assert.deepEqual(unworded(outside(await load(repo))), [
			{
				"rule": "tree.outside",
				"key": "tree.outside:F-2:src/tabs.ts",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
	});

	const tested = {
		...strayed,
		".backlog/features/F-1 - Find-and-replace.json": {
			...strayed[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["src/find/", "test/find.test.ts"]
		},
		"test/find.test.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines({
			...later,
			"tests": [
				{ "id": "test/find.test.ts#Find › finds the next match", "outcome": "pass" }
			]
		})
	};

	await withRepo(tested, async function(repo) {
		assert.deepEqual(outside(await load(repo)).map((problem) => problem.message), [
			"F-2 owns src/tabs.ts, which is outside src/find/, the home of its parent F-1. Move the file, or give it to a feature whose home it's in."
		]);
	});

	const { ".backlog/features/F-1 - Find-and-replace.json": nestedRecord, ...rest } = nested;

	const retired = {
		...rest,
		".backlog/archive/features/F-1 - Find-and-replace.json": nestedRecord,
		"src/find/panel.ts": "export {};\n"
	};

	await withRepo(retired, async function(repo) {
		assert.deepEqual(unworded(liveArchives(await load(repo))), [
			{
				"rule": "archive.live",
				"key": "archive.live:F-1",
				"severity": "error",
				"from": "backlog",
				"features": ["F-1"]
			}
		]);
	});

	const { ".backlog/features/F-1 - Find-and-replace.json": findAndReplaceRecord, ...others } = findAndReplace;

	const claiming = {
		...others,
		".backlog/archive/features/F-1 - Find-and-replace.json": {
			...findAndReplaceRecord,
			"tests": ["src/find/selection.test.ts"]
		},
		"src/find/selection.test.ts": "export {};\n",
		".silo/runs/ada.jsonl": runLines(later)
	};

	await withRepo(claiming, async function(repo) {
		assert.deepEqual(liveArchives(await load(repo)).map((problem) => problem.message), [
			"F-1 is archived, but it still claims src/find/selection.test.ts#Replace in selection › replaces only the selected text, src/find/selection.test.ts#Replace in selection › keeps the selection after replacing. Give them to a live feature, or delete them."
		]);
	});
}
