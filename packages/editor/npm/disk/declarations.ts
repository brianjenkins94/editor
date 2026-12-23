import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";

const DECLARATION = /\.d\.[cm]?ts$/u;
const SPECIFIER = /(?:\bfrom|\bimport|\bimport\(|\brequire\(|<reference\s+path=)\s*["']([^"'\n]+)["']/gu;

// The files of its package a declaration file imports, those there: `./a.js` is a.d.ts, `./a.mjs` a.d.mts, and `./a` its
// declarations or its index's.
export function importedBy(file: string, text: string, has: (path: string) => boolean): string[] {
	const found = new Set<string>();
	const reference = /<reference\s+path=/u;

	for (const [whole, specifier] of text.matchAll(SPECIFIER)) {
		if (!specifier.startsWith(".") && !reference.test(whole)) {
			continue;
		}

		const at = path.posix.join(path.posix.dirname(file), specifier);
		const declared = [
			at,
			at.replace(/\.([cm]?)[jt]sx?$/u, ".d.$1ts"),
			`${at}.d.ts`,
			`${at}/index.d.ts`,
			`${at}.d.mts`,
			`${at}.d.cts`
		].find((each) => DECLARATION.test(each) && has(each));

		if (declared !== undefined) {
			found.add(declared);
		}
	}

	return [...found];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const files = new Set(["dist/index.d.ts", "dist/a.d.ts", "dist/b.d.mts", "dist/c/index.d.ts", "types/node.d.ts", "dist/d.d.ts"]);

	// What TypeScript reads next of the package, and not another package's, nor a file that isn't there.
	assert.deepEqual(importedBy("dist/index.d.ts", [
		"/// <reference path=\"../types/node.d.ts\" />",
		"import { A } from \"./a.js\";",
		"export * from './b.mjs';",
		"import \"./c\";",
		"export type D = import(\"./d\").D;",
		"import { Z } from \"zod\";",
		"import { E } from \"./gone\";"
	].join("\n"), (each) => files.has(each)), ["types/node.d.ts", "dist/a.d.ts", "dist/b.d.mts", "dist/c/index.d.ts", "dist/d.d.ts"]);
}
