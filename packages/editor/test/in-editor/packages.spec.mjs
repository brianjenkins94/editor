// A package from npm in the editor (F-48): its files read from its pinned version's tarball, as a clone's node_modules
// would hold them, so its types check what's imported from it. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, openTerminal, problems, READABLE_TERMINAL } from "./editor.mjs";

// rolldown, which loads a native binding, runs on its WebAssembly one, its threads Web Workers over the workspace's files
// (D-27): the editor's build.ts and build/inline-tests.ts bundle with it.
test("a package with a native binding runs on its WebAssembly one", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": JSON.stringify({
			"name": "bundles",
			"type": "module",
			"dependencies": { "rolldown": "^1" }
		}, undefined, 2) + "\n",
		"answer.js": "export const answer = 6 * 7;\n",
		"bundle.mjs": "import { rolldown } from \"rolldown\";\n\nconst bundle = await rolldown({ \"input\": \"answer.js\" });\nconst { output } = await bundle.generate({ \"format\": \"esm\" });\n\nconsole.log(output[0].code);\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node bundle.mjs\n");
	await expect(output).toContainText("const answer = 42;", { "timeout": 240_000 });
});

test("a package's types check what's imported from it, as in a clone", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": JSON.stringify({ "name": "minutes", "type": "module", "dependencies": { "ms": "^2" }, "devDependencies": { "@types/ms": "^2" } }, undefined, 2) + "\n",
		"index.ts": "import ms from \"ms\";\n\nconst minute: string = ms(\"1m\");\n\nconsole.log(minute);\n"
	});

	await openFile(workbench, "index.ts");
	await codeOf(workbench).press("Control+Shift+M");

	// (ms returns a number, as its declarations say: without them it would be any, and nothing would be wrong)
	await expect(workbench.locator(".markers-panel")).toContainText("Type 'number' is not assignable to type 'string'.", { "timeout": 60_000 });
});

test("types added to the manifest later check what's imported", async ({ page }) => {
	const manifest = (more) => JSON.stringify({ "name": "minutes", "type": "module", "dependencies": { "ms": "^2" }, ...more });
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": manifest({}),
		"typed.json": manifest({ "devDependencies": { "@types/ms": "^2" } }),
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
