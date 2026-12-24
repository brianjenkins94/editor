import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { fileNamed } from "./needs";
import { covers, isCode, ownersOf } from "./ownership";

const DECLARED = /^export (?:declare )?(?:async )?(?:function\*?|const enum|const|let|var|abstract class|class|enum) ([A-Za-z_$][\w$]*)/gmu;
const LISTED = /^export \{([^}]*)\}(?! from)/gmu;
const REEXPORTED = /^export (?:type )?(?:\*|\{[^}]*\})(?: as [\w$]+)? from .*$/gmu;
const QUOTED = /(["'`])([@\w./*-]+)\1/gu;

function quotedIn(text: string): string[] {
	return [
		...new Set([
			...text.matchAll(QUOTED)
		].map((match) => match[2]))
	];
}

// The values a file exports (an exported type is a contract, so isn't one), the words it uses outside its re-exports (a
// name a file only passes on isn't a use of it), and the words of its re-exports.
function namesIn(text: string): { "exported": string[]; "used": Set<string>; "named": string[]; "passedOn": string[]; "passes": Set<string> } {
	const listed = [
		...text.matchAll(LISTED)
	].flatMap((match) => match[1].split(",")).map((entry) => entry.trim()).filter((entry) => entry !== "" && !entry.startsWith("type ")).map((entry) => entry.split(/\s+as\s+/u).at(-1));

	// (an export in a template is the code it writes, not this file's)
	const declared = [
		...text.matchAll(DECLARED)
	].filter(({ index }) => text.slice(0, index).split("`").length % 2 === 1).map((match) => match[1]);
	const passedOn = [
		...text.matchAll(REEXPORTED)
	].map(([line]) => line).join("\n");

	return {
		"named": quotedIn(text),
		"passedOn": quotedIn(passedOn),
		"passes": new Set(passedOn.match(/[A-Za-z_$][\w$]*/gu) ?? []),
		"exported": [
			...new Set([
				...declared,
				...listed
			])
		],
		"used": new Set(text.replaceAll(REEXPORTED, "").match(/[A-Za-z_$][\w$]*/gu) ?? [])
	};
}

// Each package of the repository's, by its name: its folder, and the files its exports name.
function packagesIn(model: Model): Map<string, { "folder": string; "exports": Record<string, unknown> }> {
	return new Map(model.tracked.filter((file) => file.endsWith("/package.json")).map(function(file) {
		const manifest = JSON.parse(fs.readFileSync(path.join(model.repo, file)));

		return [
			manifest["name"],
			{
				"folder": path.posix.dirname(file),
				"exports": manifest["exports"] ?? {}
			}
		];
	}));
}

// The repository's files a string in a file names: a path from its folder, or from one above it as a build's entry point
// is, one a build globs, or a package of the repository's, by its exports. A path to nothing from its folder may be
// served from another, as a spec's editor.ts is, so it names every file of that name.
function filesNamed(quoted: string, file: string, tracked: ReadonlySet<string>, packages: ReturnType<typeof packagesIn>): string[] {
	const folder = path.posix.dirname(file);

	if (quoted.includes("*")) {
		const globbed = new RegExp("^" + path.posix.join(folder, quoted).replaceAll(".", "\\.").replaceAll(/\*+/gu, (stars) => (stars === "*"
			? "[^/]*"
			: ".*")) + "$", "u");

		return [...tracked].filter((candidate) => globbed.test(candidate));
	}

	if (/^\.{1,2}(?:\/|$)/u.test(quoted)) {
		const found = fileNamed(path.posix.join(folder, quoted), tracked);

		return found === undefined
			? [...tracked].filter((candidate) => path.posix.basename(candidate) === path.posix.basename(quoted))
			: [found];
	}

	const [name] = /^(?:@[^/]+\/)?[^/]+/u.exec(quoted) ?? [""];
	const inside = packages.get(name);

	if (inside !== undefined) {
		const asked = "." + quoted.slice(name.length);

		return Object.entries(inside.exports).flatMap(function([key, target]) {
			const [before, after] = key.split("*");
			const part = after === undefined
				? ""
				: asked.slice(before.length, asked.length - after.length);

			return key.replace("*", part) === asked
				? [
						JSON.stringify(target).matchAll(/"(\.\/[^"]+)"/gu).toArray()
					].flat().map(([, at]) => path.posix.join(inside.folder, at.replace("*", part)))
				: [];
		}).filter((found) => tracked.has(found));
	}

	if (!/\/|\.[cm]?[jt]sx?$/u.test(quoted)) {
		return [];
	}

	const folders = folder.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"));

	return ["", ...folders].map((from) => fileNamed(path.posix.join(from, quoted.replace(/^\//u, "")), tracked)).filter((found) => found !== undefined);
}

// What each feature's files export that no other code file naming them names (D-20), but a file listed in the config's api, whose
// exports are for something other than this repository's code.
export function unusedExports(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.exports.unused");

	const files = model.tracked.filter((file) => isCode(model, file) && !file.endsWith(".d.ts"));
	const names = new Map(files.map((file) => [
		file,
		namesIn(fs.readFileSync(path.join(model.repo, file)))
	]));
	const tracked = new Set(files);
	const packages = packagesIn(model);
	const reaches = new Map([...names].map(([file, { named, passedOn }]) => [
		file,
		{
			"named": new Set(named.flatMap((quoted) => filesNamed(quoted, file, tracked, packages))),
			"passedOn": new Set(passedOn.flatMap((quoted) => filesNamed(quoted, file, tracked, packages)))
		}
	]));

	const naming = new Map<string, string[]>();

	for (const [file, { named }] of reaches) {
		for (const each of named) {
			naming.set(each, naming.get(each) ?? []);
			naming.get(each).push(file);
		}
	}

	// (a file that passes a file's exports on is imported for them: what imports it is what may use them)
	function importersOf(file: string, seen = new Set<string>()): Set<string> {
		for (const other of naming.get(file) ?? []) {
			if (other !== file && !seen.has(other)) {
				seen.add(other);

				if (reaches.get(other).passedOn.has(file)) {
					importersOf(other, seen);
				}
			}
		}

		return seen;
	}

	const api = model.config["api"] ?? [];
	const isApi = (file: string): boolean => api.some((entry) => covers(entry, file));
	const counted = [...names].filter(([file]) => !isApi(file));
	const unused = new Map<string, string[]>();

	for (const [file, { exported }] of counted) {
		const importers = exported.length === 0
			? []
			: [
					...importersOf(file)
				].filter((other) => other !== file);
		// (a file in the api that passes a name on exports it for programs: that's a use of it)
		const nobody = exported.filter((name) => !importers.some((other) => names.get(other).used.has(name) || (isApi(other) && names.get(other).passes.has(name))));

		if (nobody.length > 0) {
			for (const feature of ownersOf(model, file)) {
				unused.set(feature, [
					...unused.get(feature) ?? [],
					file + "'s " + nobody.join(", ")
				]);
			}
		}
	}

	return [...unused].toSorted(([one], [other]) => one.localeCompare(other, undefined, { "numeric": true })).map(function([feature, listed]) {
		return {
			"rule": "export.unused",
			"key": "export.unused:" + feature,
			"severity": "finding",
			"from": "backlog",
			"features": [feature],
			"message": feature + "'s files export what no file that imports them names: " + listed.join("; ") + ". Remove what nothing calls, stop exporting what only its file uses, or add a file whose exports are for programs to .backlog/config.json's api."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, unworded, withRepo } = await import("./repo");

	// F-2's file exports a function another file calls, one a file calls through the file that passes it on, a constant
	// only a file that doesn't import it names, a function only re-exported, one F-1's stand-in for a Node module passes on,
	// and a type; that stand-in exports for programs, so it's listed in the api, and its package is imported by name.
	const exporting = {
		...findAndReplace,
		".backlog/config.json": {
			...findAndReplace[".backlog/config.json"],
			"api": ["src/shims/"]
		},
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": [
				"src/find/panel.ts",
				"src/find/index.ts",
				"src/shims/",
				"src/pattern/",
				"src/app.ts"
			]
		},
		"src/find/selection.ts": "export function replaceIn() {}\nexport function select() {}\nexport const SPARE = 1;\nexport function helper() {}\nexport function tidy() {}\nexport interface Range { \"start\": number }\n",
		"src/find/panel.ts": "import { replaceIn } from \"./selection\";\nexport { helper } from \"./selection\";\n\nreplaceIn();\n",
		"src/find/index.ts": "export { select } from \"./selection\";\n",
		"src/pattern/package.json": "{ \"name\": \"pattern\", \"exports\": { \"./*\": \"./src/*.ts\" } }",
		"src/pattern/src/word.ts": "export const word = /a/u;\n\nconst SPARE = word;\n",
		"src/app.ts": "import { select } from \"./find\";\nimport { word } from \"pattern/word\";\n\nselect(word);\n",
		"src/shims/os.ts": "export function cpus() {\n\treturn [];\n}\n",
		"src/shims/path.ts": "export { tidy as normalize } from \"../find/selection\";\n"
	};

	await withRepo(exporting, async function(repo) {
		const problems = unusedExports(await load(repo));

		assert.deepEqual(unworded(problems), [
			{
				"rule": "export.unused",
				"key": "export.unused:F-2",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-2"]
			}
		]);
		assert.match(problems[0].message, /src\/find\/selection\.ts's SPARE, helper\. /u);
	});
}
