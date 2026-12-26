/**
 * A value looked for across every run kept (extensions/margin/find.ts): found in the file that saw it, and shown where
 * its code is now. Runs in the editor: test/in-editor.ts.
 */
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, runCommand } from "./editor";

test("a value a run saw is found by typing it, and shown in the call that saw it, on its code after an edit moved it", async ({ page }) => {
	const workbench = await openEditor(page, {
		"summed.ts": "const rate = 2;\n\nfunction priced(count: number): number {\n\treturn count * rate;\n}\n\nfor (const count of [7, 2121, 9]) {\n\tconsole.log(priced(count));\n}\n",
		"other.ts": "const other = 7;\n\nconsole.log(other);\n"
	});
	const value = (text) => workbench.locator("value-row", { "hasText": text }).first();
	const row = (text) => workbench.locator(".quick-input-list .monaco-list-row", { "hasText": text });
	const picker = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();

	await openFile(workbench, "summed.ts");
	await runCommand(workbench, "Editor: Run File");
	await expect(value("3/3")).toBeVisible({ "timeout": 60_000 });

	await codeOf(workbench).press("ControlOrMeta+Home");
	await codeOf(workbench).pressSequentially("// moved down");
	await codeOf(workbench).press("Enter");
	await codeOf(workbench).press("ControlOrMeta+s");

	await openFile(workbench, "other.ts");
	await runCommand(workbench, "Editor: Run File");
	await expect(value("7")).toBeVisible({ "timeout": 60_000 });

	await runCommand(workbench, "Margin: Find a Value Runs Saw");
	await picker.fill("424");
	await expect(row("summed.ts:4")).toHaveCount(1, { "timeout": 30_000 });
	await expect(row("other.ts")).toHaveCount(0);
	await row("summed.ts:4").click();

	await expect(workbench.locator(".statusbar-item", { "hasText": "Ln 5, Col 1" })).toBeVisible({ "timeout": 30_000 });
	await expect(value("2/3")).toBeVisible();
	await expect(value("4242")).toBeVisible();
});
