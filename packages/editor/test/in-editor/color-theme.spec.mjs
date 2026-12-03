/**
 * A colour theme, as a person picks one (workbench/theme-follow.ts): VS Code draws in it, and the shell does too. Runs in
 * the editor: Run Spec.
 */
import { expect, test } from "@playwright/test";

import { openEditor } from "./editor.mjs";

/** "Preferences: Color Theme", `theme` picked. */
async function pickTheme(workbench, theme) {
	const input = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();

	// (in the palette, "Browse Color Themes in Marketplace" comes before it: down to it, as a person goes)
	const command = workbench.locator(".quick-input-list .monaco-list-row.focused", { "hasText": "Preferences: Color Theme" });

	await workbench.locator(".monaco-workbench").first().press("F1");
	await input.fill(">Preferences: Color Theme");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": "Preferences: Color Theme" }).first()).toBeVisible({ "timeout": 15_000 });

	for (let down = 0; down < 5 && await command.count() === 0; down += 1) {
		await input.press("ArrowDown");
	}

	await expect(command).toHaveCount(1);
	await input.press("Enter");
	// (the picker, its list drawn only as far as it shows: filtered to the theme, it's the one Enter picks)
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": "Light Modern" }).first()).toBeVisible({ "timeout": 15_000 });
	await input.fill(theme);
	await expect(workbench.locator(".quick-input-list .monaco-list-row").first()).toContainText(theme, { "timeout": 15_000 });
	await input.press("Enter");
}

test("a colour theme picked: VS Code draws in it, and so does the shell", async ({ page }) => {
	const workbench = await openEditor(page, { "a.txt": "a\n" });

	await pickTheme(workbench, "Dark+");
	await expect(page.locator("body")).toHaveCSS("--vscode-editor-background", /^#1e1e1e$/iu, { "timeout": 30_000 });

	await pickTheme(workbench, "Light+");
	await expect(page.locator("body")).toHaveCSS("--vscode-editor-background", /^#ffffff$/iu, { "timeout": 30_000 });
});
