import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";

const LANGUAGE = url.fileURLToPath(new URL("../../bablr-language-ts/", import.meta.url));

// What a parse depends on: the grammar, the span walk, and the BABLR packages installed for it, by version, as they
// float. (each found as Node finds it, up from the grammar's folder)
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

// The version BABLR's worker keeps its parses under (editor:bablr-version), so a change to what a parse depends on
// drops the parses it made stale.
export function bablrVersion(): Plugin {
	const id = "editor:bablr-version";

	return {
		"name": "editor-bablr-version",
		"resolveId": (source) => (source === id
			? `\0${id}`
			: undefined),
		"load": function(moduleId) {
			if (moduleId !== `\0${id}`) {
				return undefined;
			}

			const { dependencies } = JSON.parse(fs.readFileSync(path.join(LANGUAGE, "package.json"))) as { "dependencies": Record<string, string> };
			const inputs = [
				fs.readFileSync(path.join(LANGUAGE, "lib", "grammar.ts")),
				fs.readFileSync(path.join(LANGUAGE, "lib", "spans.ts")),
				...Object.keys(dependencies).toSorted().map(installed)
			];

			return `export default ${JSON.stringify(createHash("sha1").update(inputs.join("\0")).digest("hex").slice(0, 12))};`;
		}
	};
}
