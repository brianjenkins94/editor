// A package from npm in the editor (F-48): its files read from its pinned version's tarball, as a clone's node_modules
// would hold them, so its types check what's imported from it. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, openTerminal, problems, READABLE_TERMINAL } from "./editor.mjs";

// rolldown, which loads a native binding, runs on its WebAssembly one, its threads Web Workers over the workspace's files
// (D-27): the editor's build.ts and build/inline-tests.ts bundle with it. lightningcss, which Vite minifies CSS with, is
// its authors' WebAssembly build (D-55).
test("a package with a native binding runs on its WebAssembly one", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": JSON.stringify({
			"name": "bundles",
			"type": "module",
			"dependencies": { "lightningcss": "^1", "rolldown": "^1" }
		}, undefined, 2) + "\n",
		"answer.js": "export const answer = 6 * 7;\n",
		// (one short line, as the test's terminal shows few: what's printed before the prompt can be gone as soon as it's there)
		"bundle.mjs": [
			"import { transform } from \"lightningcss\";",
			"import { rolldown } from \"rolldown\";",
			"",
			"const bundle = await rolldown({ \"input\": \"answer.js\" });",
			"const { output } = await bundle.generate({ \"format\": \"esm\" });",
			"const { code } = transform({ \"filename\": \"a.css\", \"code\": Buffer.from(\"a { margin: 0px 0px }\"), \"minify\": true });",
			"",
			"console.log(output[0].code.match(/const answer.*/)[0], String(code));",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node bundle.mjs\n");
	await expect(output).toContainText("const answer = 42; a{margin:0}", { "timeout": 240_000 });
});

// esbuild, a native binary, is its WebAssembly build in a run (D-52), reading the program's files and a package no run has
// asked for yet, under its scope's folder: the editor's build/eslint.ts bundles ESLint with it.
test("a program builds with esbuild", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": JSON.stringify({
			"name": "bundles",
			"type": "module",
			"dependencies": { "@noble/hashes": "^2" },
			"devDependencies": { "esbuild": "latest" }
		}, undefined, 2) + "\n",
		"answer.ts": "import { bytesToHex } from \"@noble/hashes/utils.js\";\n\nexport const answer: string = bytesToHex(new Uint8Array([6, 7]));\n",
		"entry.ts": "import { answer } from \"./answer\";\n\nconsole.log(NAMED, answer);\n",
		"bundle.mjs": [
			"import { readFileSync } from \"node:fs\";",
			"import { build } from \"esbuild\";",
			"",
			"const said = [];",
			"",
			"for (const named of [\"first\", \"second\"]) {",
			"\tawait build({ \"entryPoints\": [\"entry.ts\"], \"bundle\": true, \"format\": \"esm\", \"define\": { \"NAMED\": JSON.stringify(named) }, \"outfile\": \"dist/\" + named + \"/entry.js\" });",
			"\tsaid.push(readFileSync(\"dist/\" + named + \"/entry.js\", \"utf8\").match(/function bytesToHex|console\\.log\\(\"\\w+\"/g).join(\" \"));",
			"}",
			"",
			"console.log(said.join(\" \").replace(/function |console\\.log/g, \"\"));",
			""
		].join("\n"),
		// (what esbuild writes, allowed, so the run doesn't stop to ask: D-16)
		".silo/policy.json": JSON.stringify({
			"version": 1,
			"rules": [
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" },
							{ "target_id": "resource", "operator_id": "starts_with", "argument": "/workspace/dist" }
						]
					},
					"then": [
						{ "action_id": "allow" }
					]
				}
			]
		})
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node bundle.mjs\n");
	await expect(output).toContainText("bytesToHex (\"first\" bytesToHex (\"second\"", { "timeout": 120_000 });
});

test("a package's types check what's imported from it, as in a clone", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": JSON.stringify({
			"name": "minutes",
			"type": "module",
			"dependencies": { "ms": "^2" },
			"devDependencies": { "@types/ms": "^2" }
		}, undefined, 2) + "\n",
		"index.ts": "import ms from \"ms\";\n\nconst minute: string = ms(\"1m\");\n\nconsole.log(minute);\n"
	});

	await openFile(workbench, "index.ts");
	await codeOf(workbench).press("Control+Shift+M");

	// (ms returns a number, as its declarations say: without them it would be any, and nothing would be wrong)
	await expect(workbench.locator(".markers-panel")).toContainText("Type 'number' is not assignable to type 'string'.", { "timeout": 60_000 });
});

test("types added to the manifest later check what's imported", async ({ page }) => {
	const manifest = (more) => JSON.stringify({
		"name": "minutes",
		"type": "module",
		"dependencies": { "ms": "^2" },
		...more
	});
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": manifest({}),
		"typed.json": manifest({
			"devDependencies": { "@types/ms": "^2" }
		}),
		"index.ts": "import ms from \"ms\";\n\nconst minute: string = ms(\"1m\");\n\nconsole.log(minute);\n"
	});
	const markers = workbench.locator(".markers-panel");

	await openFile(workbench, "index.ts");
	await problems(workbench);
	await expect(markers).toContainText("Could not find a declaration file for module 'ms'.", { "timeout": 60_000 });

	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("cat typed.json > package.json && cat package.json\n");
	await expect(output).toContainText("devDependencies", { "timeout": 15_000 });
	await problems(workbench);
	await expect(markers).toContainText("Type 'number' is not assignable to type 'string'.", { "timeout": 45_000 });
});
