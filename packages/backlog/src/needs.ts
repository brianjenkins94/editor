import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { isTestFile } from "./evidence";
import { ancestry } from "./links";
import { isCode, ownersOf } from "./ownership";

// A relative import, export … from, side-effect import or import(), or a worker's new URL(), by its specifier.
const IMPORTED = /(?:\bfrom|^import|\bimport\s*\(|\bnew URL\()\s*["'](\.{1,2}\/[^"']*)["']/gmu;

// What imports only types: gone once the code runs.
const TYPES = /^(?:import|export) type\b[^;]*;|\btypeof import\([^)]*\)|\bimport\([^)]*\)\.[A-Z]\w*/gmu;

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

// (each path looked up once: the same packages and files are imported all over)
const namedByFiles = new WeakMap<ReadonlySet<string>, Map<string, string | undefined>>();

// The repository's file a path names as an import does, its extension left out or a folder's index.
export function fileNamed(named: string, tracked: ReadonlySet<string>): string | undefined {
	let known = namedByFiles.get(tracked);

	if (known === undefined) {
		known = new Map();
		namedByFiles.set(tracked, known);
	}

	if (!known.has(named)) {
		known.set(named, [
			...EXTENSIONS.map((extension) => named + extension),
			named.replace(/\.js$/u, ".ts")
		].find((candidate) => tracked.has(candidate)));
	}

	return known.get(named);
}

interface Imports {
	"needs": Map<string, Set<string>>;
	// (by importer and imported, one file of each that does it as it runs)
	"runs": Map<string, Map<string, [string, string]>>;
}

const derived = new WeakMap<Model, Imports>();

// The repository's files a file's code imports, without the ?script or the like a bundler reads.
function importsOf(code: string, file: string, tracked: Set<string>): string[] {
	return [
		...code.matchAll(IMPORTED)
	].map(([, specifier]) => fileNamed(path.posix.join(path.posix.dirname(file), specifier.replace(/\?.*$/u, "")), tracked)).filter((imported) => imported !== undefined);
}

function isKin(model: Model, feature: string, other: string) {
	return ancestry(model, feature).includes(other) || ancestry(model, other).includes(feature);
}

// The features whose code each feature's own imports, but its parents and children.
function importsIn(model: Model, parent: Logger): Imports {
	let imports = derived.get(model);

	if (imports === undefined) {
		using span = parent.span("backlog.needs.imported");

		const tracked = new Set(model.tracked);

		imports = {
			"needs": new Map(),
			"runs": new Map()
		};

		for (const file of model.tracked.filter((each) => isCode(model, each) && !each.endsWith(".d.ts"))) {
			// (its inline tests may reach anything, as may a test and what's beside it for tests to use)
			const [code] = fs.readFileSync(path.join(model.repo, file)).split(/^if \(isEntry\(import\.meta\)\) \{$/mu);
			const running = new Set(isTestFile(model, file) || file.split("/").includes("test")
				? []
				: importsOf(code.replaceAll(TYPES, ""), file, tracked));
			const links = importsOf(code, file, tracked).flatMap((imported) => ownersOf(model, imported).flatMap((owner) => ownersOf(model, file).filter((each) => !isKin(model, each, owner)).map((importer) => ({ "importer": importer, "owner": owner, "imported": imported }))));

			for (const { importer, owner, imported } of links) {
				imports.needs.set(importer, (imports.needs.get(importer) ?? new Set()).add(owner));

				if (running.has(imported)) {
					imports.runs.set(importer, (imports.runs.get(importer) ?? new Map<string, [string, string]>()).set(owner, [file, imported]));
				}
			}
		}

		span.info("derived", { "features": imports.needs.size });
		derived.set(model, imports);
	}

	return imports;
}

// What a feature needs that its code shows. A record's needs are for what no code shows yet, so readiness reads both.
export function importedNeeds(model: Model, feature: string, parent: Logger = log): string[] {
	return [
		...importsIn(model, parent).needs.get(feature) ?? []
	];
}

// Each feature one's imports lead to, itself where they lead back, with the shortest way there.
function waysFrom(runs: Imports["runs"], start: string): Map<string, string[]> {
	const ways = new Map<string, string[]>();
	const queue = [
		[start]
	];

	for (const way of queue) {
		for (const next of runs.get(way.at(-1))?.keys() ?? []) {
			if (!ways.has(next)) {
				ways.set(next, [...way, next]);
				queue.push([...way, next]);
			}
		}
	}

	return ways;
}

// Features whose code imports each other's as it runs, round to where it started: none of them changes, or is read, alone.
// A loop a decision accepts is a finding, by the features in it, so one more of them is an error again.
export function importLoops(model: Model, parent: Logger = log): Problem[] {
	const { runs } = importsIn(model, parent);
	const ways = new Map([
		...runs.keys()
	].map((feature) => [
		feature,
		waysFrom(runs, feature)
	]));
	const loops = new Set([
		...ways.keys()
	].filter((feature) => ways.get(feature).has(feature)).map((feature) => [
		...ways.get(feature).keys()
	].filter((other) => ways.get(other)?.has(feature)).toSorted((one, other) => one.localeCompare(other, "en", { "numeric": true })).join(",")));

	return [...loops].map(function(ids) {
		const features = ids.split(",");
		const key = "import.cycle:" + ids;
		const [way] = features.map((feature) => ways.get(feature).get(feature)).toSorted((one, other) => one.length - other.length);
		const steps = way.slice(1).map(function(to, index) {
			const [file, imported] = runs.get(way[index]).get(to);

			return `${way[index]}'s ${file} imports ${to}'s ${imported}`;
		});

		return {
			"rule": "import.cycle",
			"key": key,
			"severity": Object.values(model.decisions).some((decision) => (decision["accepts"] ?? []).includes(key))
				? "finding"
				: "error",
			"from": "backlog",
			"features": features,
			"message": features.join(", ") + " import each other in a loop: " + steps.join(", and ") + ". Move what they share into the one that needs least, or a feature of its own."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, regularExpressions, unworded, withRepo } = await import("./repo");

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

	// F-2's selection and F-3's pattern import each other: an error, until a decision accepts it, by the features in it.
	const loop = {
		...findAndReplace,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": {
			...regularExpressions,
			"owns": ["src/find/regex.ts"]
		},
		"src/find/regex.ts": "import { selected } from \"./selection\";\n\nexport const pattern = selected;\n",
		"src/find/selection.ts": "export const selected = /a/u;\nexport const found = new Worker(new URL(\"./regex.ts\", import.meta.url));\n"
	};
	const problem = {
		"rule": "import.cycle",
		"key": "import.cycle:F-2,F-3",
		"severity": "error",
		"from": "backlog",
		"features": ["F-2", "F-3"]
	};

	await withRepo(loop, async function(repo) {
		assert.deepEqual(unworded(importLoops(await load(repo))), [problem]);
	});

	await withRepo({
		...loop,
		".backlog/decisions/D-2 - Selection-and-pattern-stay-one.json": {
			"title": "Selection and pattern stay one",
			"features": ["F-2"],
			"accepts": [problem.key],
			"decision": "They're taken apart once a third thing needs a pattern."
		}
	}, async function(repo) {
		assert.deepEqual(unworded(importLoops(await load(repo))), [
			{ ...problem, "severity": "finding" }
		]);
	});

	// Types are gone once the code runs, so they close no loop.
	await withRepo({
		...loop,
		"src/find/regex.ts": "import type { Selected } from \"./selection\";\n\nexport type Pattern = Selected | import(\"./selection\").Found;\n"
	}, async function(repo) {
		assert.deepEqual(importLoops(await load(repo)), []);
	});
}
