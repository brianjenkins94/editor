import type { Logger } from "@brianjenkins94/util/logger";
import type { Model } from "./load";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { ancestry } from "./links";
import { isCode, ownersOf } from "./ownership";

// A relative import, export … from, side-effect import or import(), by its specifier.
const IMPORTED = /(?:\bfrom|^import|\bimport\s*\()\s*["'](\.{1,2}\/[^"']*)["']/gmu;

const EXTENSIONS = [
	"",
	".ts",
	".tsx",
	".mts",
	".js",
	".mjs",
	".jsx",
	"/index.ts",
	"/index.tsx",
	"/index.js"
];

// The repository's file a path names as an import does, its extension left out or a folder's index.
export function fileNamed(named: string, tracked: ReadonlySet<string>): string | undefined {
	return [
		...EXTENSIONS.map((extension) => named + extension),
		named.replace(/\.js$/u, ".ts")
	].find((candidate) => tracked.has(candidate));
}

const derived = new WeakMap<Model, Map<string, Set<string>>>();

// The repository's files a file imports, as written outside its inline tests, which may reach anything.
function importsOf(model: Model, file: string, tracked: Set<string>): string[] {
	const [code] = fs.readFileSync(path.join(model.repo, file)).split(/^if \(isEntry\(import\.meta\)\) \{$/mu);

	return [
		...code.matchAll(IMPORTED)
	].map(([, specifier]) => fileNamed(path.posix.join(path.posix.dirname(file), specifier), tracked)).filter((imported) => imported !== undefined);
}

function isKin(model: Model, feature: string, other: string) {
	return ancestry(model, feature).includes(other) || ancestry(model, other).includes(feature);
}

// What a feature needs that its code shows: the features whose code its own imports, but its parents and children.
// A record's needs are for what no code shows yet, so readiness reads both.
export function importedNeeds(model: Model, feature: string, parent: Logger = log): string[] {
	if (!derived.has(model)) {
		using span = parent.span("backlog.needs.imported");

		const tracked = new Set(model.tracked);
		const needs = new Map<string, Set<string>>();

		for (const file of model.tracked.filter((each) => isCode(model, each) && !each.endsWith(".d.ts"))) {
			const importers = ownersOf(model, file);

			for (const owner of importsOf(model, file, tracked).flatMap((imported) => ownersOf(model, imported))) {
				for (const importer of importers.filter((each) => !isKin(model, each, owner))) {
					needs.set(importer, (needs.get(importer) ?? new Set()).add(owner));
				}
			}
		}

		span.info("derived", { "features": needs.size });
		derived.set(model, needs);
	}

	return [
		...derived.get(model).get(feature) ?? []
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, regularExpressions, withRepo } = await import("./repo");

	// F-2's selection imports F-3's pattern, and F-1's panel its child F-2's selection; an inline test may import anything.
	await withRepo({
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["src/find/panel.ts"]
		},
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...regularExpressions,
			"owns": ["src/find/regex.ts"]
		},
		"src/find/regex.ts": "export const pattern = /a/u;\n",
		"src/find/selection.ts": "import { pattern } from \"./regex\";\n\nexport const found = pattern;\n",
		"src/find/panel.ts": "import { found } from \"./selection.js\";\n\nexport const shown = found;\n\nif (isEntry(import.meta)) {\n\tawait import(\"./regex\");\n}\n"
	}, async function(repo) {
		const model = await load(repo);

		assert.deepEqual(importedNeeds(model, "F-2"), ["F-3"]);
		assert.deepEqual(importedNeeds(model, "F-1"), []);
	});
}
