// What a change made and fixed (workbench/agent-tools/code-tools.ts), as a person asks for it: Problems: What the Change Made and Fixed…,
// with what was there before left out. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL, runCommand } from "./editor";

test("the problems a change made and fixed are listed, those there before left out, and one picked opens its line", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"tsconfig.json": "{ \"compilerOptions\": { \"module\": \"esnext\", \"moduleResolution\": \"bundler\", \"target\": \"esnext\", \"strict\": true } }\n",
		"rate.ts": "export const rate = 2;\nexport const stale: string = 1;\n",
		"total.ts": "import { rate } from \"./rate\";\n\nexport const total: number = rate * 10;\n",
		"unit.ts": "export const unit: number = \"one\";\n"
	});
	const terminal = await openTerminal(workbench);

	// The rate is text now, which breaks the total that multiplies it, and the unit is a number, as it said.
	await terminal.input.pressSequentially("git add . && git commit -m before && echo 'export const rate = \"two\";' > rate.ts && echo 'export const stale: string = 1;' >> rate.ts && echo 'export const unit: number = 1;' > unit.ts && echo d''one\n");
	await expect(terminal.output).toContainText("done", { "timeout": 60_000 });

	await runCommand(workbench, "Problems: What the Change Made and Fixed");

	const list = workbench.locator(".quick-input-widget");
	const rows = list.locator(".quick-input-list .monaco-list-row");

	await expect(list.getByText("1 made, 1 fixed since the last commit")).toBeVisible({ "timeout": 120_000 });
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toContainText("total.ts:3");
	await expect(rows.nth(0)).toContainText("by rate.ts");
	await expect(rows.nth(1)).toContainText("unit.ts:1");

	await rows.nth(0).click();
	await expect(workbench.locator(".tab.active")).toContainText("total.ts");
	await expect(workbench.getByText("Ln 3, Col 30")).toBeVisible();
});
