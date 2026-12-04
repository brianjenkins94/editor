// The debugger (packages/editor/debug.ts): F5 runs the open file in Run File's worker, and what it logs shows in the
// Debug Console. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile } from "./editor.mjs";

test("F5 runs the open file, and what it logs is the Debug Console's", async ({ page }) => {
	const workbench = await openEditor(page, { "two.ts": "console.log(\"one\");\nconsole.log(\"two\");\n" });

	await openFile(workbench, "two.ts");
	await codeOf(workbench).press("F5");

	const console = workbench.locator(".repl");

	await expect(console).toContainText("one", { "timeout": 30_000 });
	await expect(console).toContainText("two");
});
