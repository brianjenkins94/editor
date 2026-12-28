// What a save sets off (packages/editor/workbench/saves/index.ts): what no test notices gone, and what only it used, is one
// suggestion in the Margin, which taken is one edit, and left isn't made again. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, runCommand } from "./editor";

const CODE = "export function add(one, other) {\n\tconst began = Date.now();\n\tconst took = Date.now() - began;\n\tglobalThis.took = took;\n\treturn one + other;\n}\n";

test("a save suggests taking out what no test notices gone, with what only it used", async ({ page }) => {
	const workbench = await openEditor(page, {
		"add.mjs": CODE,
		"add.test.mjs": "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\n"
	});
	const suggestion = workbench.locator(".pane-item", { "hasText": "No test notices this gone, nor lines 2, 3 with it, so they're unneeded, or untested. 1 test tried." });

	await openFile(workbench, "add.test.mjs");
	await runCommand(workbench, "Editor: Run File");
	await openFile(workbench, "add.mjs");

	const code = codeOf(workbench);

	await code.press("Control+s");
	// (no agent says whether it's needed, so it's only counted until it's asked for)
	await workbench.locator(".pane-item", { "hasText": "1 place no test notices gone" }).getByText("Show").click({ "timeout": 90_000 });
	await expect(suggestion).toBeVisible();

	// (left, it isn't made again)
	await suggestion.hover();
	await suggestion.getByText("Leave").click();
	await expect(suggestion).toHaveCount(0);

	// (its code changed, it is: by what ESLint, as the file's saved, doesn't take out)
	await code.press("Control+End");
	await code.press("ArrowUp");
	await code.press("ArrowUp");
	await code.press("End");
	await code.pressSequentially(" // both");
	await code.press("Control+s");
	await expect(suggestion).toBeVisible({ "timeout": 90_000 });
	await suggestion.getByText("Take out").click();
	await expect(workbench.locator(".editor-instance .view-lines").first()).not.toContainText("began");
	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("one + other");
});

test("files saved one after another are each looked at", async ({ page }) => {
	const names = ["one", "two", "three"];
	const workbench = await openEditor(page, {
		...Object.fromEntries(names.map((name) => [`${name}.mjs`, `export function ${name}(value) {\n\tglobalThis.${name} = true;\n\treturn value;\n}\n`])),
		"all.test.mjs": `import assert from "node:assert";\nimport { test } from "node:test";\n${names.map((name) => `import { ${name} } from "./${name}.mjs";\n`).join("")}\ntest("all", () => { assert.equal(one(two(three(1))), 1); });\n`
	});
	const suggestion = workbench.locator(".pane-item", { "hasText": "1 place no test notices gone" });

	await openFile(workbench, "all.test.mjs");
	await runCommand(workbench, "Editor: Run File");

	for (const name of names) {
		await openFile(workbench, `${name}.mjs`);
		await codeOf(workbench).press("Control+s");
	}

	for (const name of names) {
		await openFile(workbench, `${name}.mjs`);
		await expect(suggestion).toBeVisible({ "timeout": 30_000 });
	}
});
