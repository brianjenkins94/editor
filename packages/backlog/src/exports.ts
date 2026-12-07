import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { covers, isCode, ownersOf } from "./ownership";

const DECLARED = /^export (?:declare )?(?:async )?(?:function\*?|const enum|const|let|var|abstract class|class|enum) ([A-Za-z_$][\w$]*)/gmu;
const LISTED = /^export \{([^}]*)\}(?! from)/gmu;
const REEXPORTED = /^export (?:type )?(?:\*|\{[^}]*\})(?: as [\w$]+)? from .*$/gmu;

// The values a file exports (an exported type is a contract, so isn't one), and the words it uses outside its
// re-exports: a name a file only passes on isn't a use of it.
function namesIn(text: string): { "exported": string[]; "used": Set<string> } {
	const listed = [
		...text.matchAll(LISTED)
	].flatMap((match) => match[1].split(",")).map((entry) => entry.trim()).filter((entry) => entry !== "" && !entry.startsWith("type ")).map((entry) => entry.split(/\s+as\s+/u).at(-1));

	return {
		"exported": [
			...new Set([
				...[
					...text.matchAll(DECLARED)
				].map((match) => match[1]),
				...listed
			])
		],
		"used": new Set(text.replaceAll(REEXPORTED, "").match(/[A-Za-z_$][\w$]*/gu) ?? [])
	};
}

// What each feature's files export that no other code file names (D-20), but a file listed in the config's api, whose
// exports are for something other than this repository's code.
export function unusedExports(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.exports.unused");

	const files = model.tracked.filter((file) => isCode(model, file) && !file.endsWith(".d.ts"));
	const names = new Map(files.map((file) => [
		file,
		namesIn(fs.readFileSync(path.join(model.repo, file)))
	]));
	const api = model.config["api"] ?? [];
	const counted = [...names].filter(([file]) => !api.some((entry) => covers(entry, file)));
	const unused = new Map<string, string[]>();

	for (const [file, { exported }] of counted) {
		const nobody = exported.filter((name) => ![...names].some(([other, { used }]) => other !== file && used.has(name)));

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
			"message": feature + "'s files export what no other file names: " + listed.join("; ") + ". Remove what nothing calls, stop exporting what only its file uses, or add a file whose exports are for programs to .backlog/config.json's api."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { findAndReplace, unworded, withRepo } = await import("./repo");

	// F-2's file exports a function another file calls, a constant and a function only re-exported, and a type; F-1's
	// stand-in for a Node module exports for programs, so it's listed in the api.
	const exporting = {
		...findAndReplace,
		".backlog/config.json": {
			...findAndReplace[".backlog/config.json"],
			"api": ["src/shims/"]
		},
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["src/find/panel.ts", "src/shims/"]
		},
		"src/find/selection.ts": "export function replaceIn() {}\nexport const SPARE = 1;\nexport function helper() {}\nexport interface Range { \"start\": number }\n",
		"src/find/panel.ts": "import { replaceIn } from \"./selection\";\nexport { helper } from \"./selection\";\n\nreplaceIn();\n",
		"src/shims/os.ts": "export function cpus() {\n\treturn [];\n}\n"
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
		assert.match(problems[0].message, /src\/find\/selection\.ts's SPARE, helper\b/u);
	});
}
