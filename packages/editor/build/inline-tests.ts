import type { Plugin } from "vite";
import { isEntry } from "@brianjenkins94/util/env";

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

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { parseSync } = await import("vite");

	const parse = (code: string) => parseSync("module.ts", code).program;
	const transform = inlineTests().transform as (this: { "parse": (code: string) => unknown }, code: string) => { "code": string } | undefined;
	const module = [
		"import { isEntry } from \"@brianjenkins94/util/env\";",
		"",
		"export const answer = 42;",
		"",
		"if (isEntry(import.meta)) {",
		"\tconst assert = (await import(\"node:assert\")).strict;",
		"",
		"\tassert.equal(answer, 42);",
		"}",
		""
	].join("\n");

	// a bundle leaves out the block under isEntry(import.meta), top-level await and all, and keeps the rest
	const bundled = transform.call({ "parse": parse }, module).code;

	assert.equal(bundled.includes("await"), false);
	assert.equal(bundled.includes("assert"), false);
	assert.ok(bundled.includes("export const answer = 42;"));
	assert.deepEqual(parseSync("module.ts", bundled).errors, []);

	// a module without one is left as it is
	assert.equal(transform.call({ "parse": parse }, "export const answer = 42;\n"), undefined);
}
