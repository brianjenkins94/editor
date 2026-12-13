// ESLint, as a person has it: the workspace's eslint and config lint a file as it's opened, and what they find is in
// Problems. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, problems, retype, runCommand } from "./editor.mjs";

// (a workspace with ESLint as a dependency, as one that lints has)
function linting(name) {
	return JSON.stringify({
		"name": name,
		"type": "module",
		"devDependencies": { "eslint": "^9" }
	}, undefined, 2) + "\n";
}

// (the settings lib's .vscode has, which fix on save and name vscode-eslint as the formatter: ESLint here is that extension)
const FIX_ON_SAVE = JSON.stringify({
	"[javascript]": {
		"editor.codeActionsOnSave": { "source.fixAll.eslint": "explicit" },
		"editor.defaultFormatter": "dbaeumer.vscode-eslint",
		"editor.formatOnSave": true
	}
}, undefined, 2) + "\n";

test("ESLint lints a file as it's opened, with the workspace's config, and what it finds is in Problems", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("linted"),
		"eslint.config.js": "export default [{ \"rules\": { \"no-unused-vars\": \"error\" } }];\n",
		"unused.js": "const unused = 1;\n"
	});

	await openFile(workbench, "unused.js");

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "no-unused-vars" })).toHaveCount(1, { "timeout": 240_000 });
});

test("What ESLint can fix in a file is fixed as it's saved, with ESLint as the formatter", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("fixed"),
		".vscode/settings.json": FIX_ON_SAVE,
		"eslint.config.js": "export default [{ \"rules\": { \"no-var\": \"error\" } }];\n",
		"fixed.js": "var fixed = 1;\n"
	});

	await openFile(workbench, "fixed.js");

	// (ESLint loaded, so the save doesn't wait on it)
	await expect((await problems(workbench)).filter({ "hasText": "no-var" })).toHaveCount(1, { "timeout": 240_000 });

	await retype(workbench, "var again = 2;");

	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("let again = 2;", { "timeout": 30_000 });
	// (a formatter that isn't there is said in the notification center, without a toast)
	await runCommand(workbench, "Notifications: Show Notifications");
	await expect(workbench.locator(".notifications-center")).toBeVisible({ "timeout": 10_000 });
	await expect(workbench.locator(".notifications-center .notification-list-item", { "hasText": "not available" })).toHaveCount(0);
});

test("A save before ESLint has loaded is made as the file is, while ESLint goes on loading", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("early"),
		".vscode/settings.json": FIX_ON_SAVE,
		// (a config that takes a minute to load, as this repository's does on a fresh page)
		"eslint.config.js": "await new Promise((resolve) => {\n\tsetTimeout(resolve, 60_000);\n});\n\nexport default [{ \"rules\": { \"no-var\": \"error\" } }];\n",
		"early.js": "let early = 1;\n"
	});

	await openFile(workbench, "early.js");
	await codeOf(workbench).press("ControlOrMeta+a");
	await codeOf(workbench).pressSequentially("var early = 0;");
	// (saved once what's typed is in, as a person saves: text that lands while a save's fix is asked for cancels the save)
	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("var early = 0;");
	await codeOf(workbench).press("ControlOrMeta+s");

	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 10_000 });
});
