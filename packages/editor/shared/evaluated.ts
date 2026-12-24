import { isEntry } from "@brianjenkins94/util/env";

export const EVAL_DIR = "/workspace/.silo/local/node-eval";

// Code given to node -e or -p, as the file it's run as: in .silo/local, which isn't kept, and as a program's node -e runs it
// too. It's CommonJS whatever package it's run in, unless it's said to be an ES module (--input-type=module) or its syntax
// is one's, as Node has it.
export function evaluated(code: string, print: boolean, module = false): { "path": string; "text": string } {
	const isModule = module || /^\s*(?:import\s*[\w{*"']|export\s)|;\s*import\s*[\w{*"'][^;]*from\b/mu.test(code) || (/\bawait\b/u.test(code) && !/\brequire\(/u.test(code));

	return {
		"path": `${EVAL_DIR}/${crypto.randomUUID().slice(0, 8)}.${isModule
			? "mjs"
			: "cjs"}`,
		"text": print
			? `console.log(${code});\n`
			: code + "\n"
	};
}

// Where the code of one of those files says its imports are found from: the folder it's run in.
export function evaluatedIn(cwd: string, file: string): string {
	return /\/node-eval\/[\da-f]{8}\.[cm]js$/u.test(file)
		? `${cwd}/[eval]`
		: file;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const kind = (code: string, module?: boolean) => evaluated(code, false, module).path.split(".").at(-1);

	assert.deepEqual([
		"const fs = require(\"fs\"); (async () => { await fs; })();",
		"console.log(\"import x from y\")",
		"import fs from \"node:fs\"; console.log(fs)",
		"console.log(1); import { sep } from \"node:path\"; console.log(sep)",
		"console.log(await import(\"node:fs\"))"
	].map((code) => kind(code)), ["cjs", "cjs", "mjs", "mjs", "mjs"]);
	assert.equal(kind("1", true), "mjs");
	assert.deepEqual([evaluated("1", false).path, "/workspace/a.js"].map((file) => evaluatedIn("/workspace/packages/a", file)), ["/workspace/packages/a/[eval]", "/workspace/a.js"]);
}
