import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";

const LANGUAGE = url.fileURLToPath(new URL("../../bablr-language-ts/", import.meta.url));

// The record a parse is made of: bablr-language-ts's copy of @bablr/record, without its validation (D-9).
const RECORD = path.join(LANGUAGE, "lib", "record.ts");

// What a parse depends on: the grammar, the span walk, the record, and the BABLR packages installed for it, by version,
// as they float. (each found as Node finds it, up from the grammar's folder)
function installed(name: string): string {
	for (let folder = LANGUAGE; ; folder = path.dirname(folder)) {
		const manifest = path.join(folder, "node_modules", name, "package.json");

		if (fs.existsSync(manifest)) {
			return name + "@" + (JSON.parse(fs.readFileSync(manifest)) as { "version": string }).version;
		}

		if (path.dirname(folder) === folder) {
			throw new Error(`Unable to find ${name} from bablr-language-ts.`);
		}
	}
}

// BABLR's worker as it's built: @bablr/record is the copy, and the version its parses are kept under
// (editor:bablr-version) is a hash of what a parse depends on, so a change to that drops the parses it made stale.
export function bablr(): Plugin {
	const id = "editor:bablr-version";

	return {
		"name": "editor-bablr",
		// (before Vite's own resolve, which finds @bablr/record in node_modules first)
		"enforce": "pre",
		"resolveId": function(source) {
			if (/^@bablr\/record(?:\/.*)?$/u.test(source)) {
				return RECORD;
			}

			return source === id
				? `\0${id}`
				: undefined;
		},
		"load": function(moduleId) {
			if (moduleId !== `\0${id}`) {
				return undefined;
			}

			for (const file of [RECORD, ...["package.json", "lib/grammar.ts", "lib/spans.ts", "lib/anchors.ts"].map((name) => path.join(LANGUAGE, name))]) {
				this.addWatchFile(file);
			}

			const { dependencies } = JSON.parse(fs.readFileSync(path.join(LANGUAGE, "package.json"))) as { "dependencies": Record<string, string> };
			const inputs = [
				fs.readFileSync(path.join(LANGUAGE, "lib", "grammar.ts")),
				fs.readFileSync(path.join(LANGUAGE, "lib", "spans.ts")),
				fs.readFileSync(path.join(LANGUAGE, "lib", "anchors.ts")),
				fs.readFileSync(RECORD),
				...Object.keys(dependencies).toSorted().map(installed)
			];

			return `export default ${JSON.stringify(createHash("sha1").update(inputs.join("\0")).digest("hex").slice(0, 12))};`;
		}
	};
}
