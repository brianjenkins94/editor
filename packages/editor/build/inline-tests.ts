import type { Plugin } from "vite";

// A bundle is never the entry, so a module's inline tests can't run in it: `isEntry(import.meta)`'s block goes, top-level
// `await` and all, which a CommonJS bundle couldn't hold. It's blanked rather than cut, so every position after it, and
// the source map, stays where it was.
export function inlineTests(): Plugin {
	return {
		"name": "inline-tests",
		"enforce": "post",
		"transform": function(code) {
			if (!code.includes("isEntry(import.meta)")) {
				return undefined;
			}

			const program = this.parse(code);
			let blanked = code;

			for (const statement of program.body) {
				if (statement.type === "IfStatement" && code.slice(statement.test.start, statement.test.end) === "isEntry(import.meta)") {
					blanked = blanked.slice(0, statement.start) + code.slice(statement.start, statement.end).replaceAll(/[^\n]/gu, " ") + blanked.slice(statement.end);
				}
			}

			return blanked === code
				? undefined
				: { "code": blanked, "map": null };
		}
	};
}
