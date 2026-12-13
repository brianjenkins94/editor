// ESLint, as a person has it: the workspace's eslint and config lint a file as it's opened, and what they find is in
// Problems. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, problems, retype, runCommand } from "./editor.mjs";

test("ESLint lints a file as it's opened, with the workspace's config, and what it finds is in Problems", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": JSON.stringify({
			"name": "linted",
			"type": "module",
			"devDependencies": { "eslint": "^9" }
		}, undefined, 2) + "\n",
		"eslint.config.js": "export default [{ \"rules\": { \"no-unused-vars\": \"error\" } }];\n",
		"unused.js": "const unused = 1;\n"
	});

	await openFile(workbench, "unused.js");

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "no-unused-vars" })).toHaveCount(1, { "timeout": 240_000 });
});

// (with the settings lib's .vscode has, which name vscode-eslint as the formatter: ESLint here is that extension)
test("What ESLint can fix in a file is fixed as it's saved, with ESLint as the formatter", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": JSON.stringify({
			"name": "fixed",
			"type": "module",
			"devDependencies": { "eslint": "^9" }
		}, undefined, 2) + "\n",
		".vscode/settings.json": JSON.stringify({
			"[javascript]": {
				"editor.codeActionsOnSave": { "source.fixAll.eslint": "explicit" },
				"editor.defaultFormatter": "dbaeumer.vscode-eslint",
				"editor.formatOnSave": true
			}
		}, undefined, 2) + "\n",
		"eslint.config.js": "export default [{ \"rules\": { \"no-var\": \"error\" } }];\n",
		"fixed.js": "var fixed = 1;\n"
	});

	await openFile(workbench, "fixed.js");

	// A save before ESLint has loaded goes on without its fix, as quick as the rest, while ESLint goes on loading.
	await codeOf(workbench).press("ControlOrMeta+a");
	await codeOf(workbench).pressSequentially("var early = 0;");
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 10_000 });

	// (ESLint loaded, so the save doesn't wait on it)
	await expect((await problems(workbench)).filter({ "hasText": "no-var" })).toHaveCount(1, { "timeout": 240_000 });

	await retype(workbench, "var again = 2;");

	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("let again = 2;", { "timeout": 30_000 });
	// (a formatter that isn't there is said in the notification center, without a toast)
	await runCommand(workbench, "Notifications: Show Notifications");
	await expect(workbench.locator(".notifications-center")).toBeVisible({ "timeout": 10_000 });
	await expect(workbench.locator(".notifications-center .notification-list-item", { "hasText": "not available" })).toHaveCount(0);
});
