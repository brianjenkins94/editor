// A workspace's own settings (.vscode/settings.json), as a person keeps them: they apply as it opens, over the editor's
// (workbench/project/index.ts announceWorkspaceSettings). Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor } from "./editor";

test("a workspace's .vscode/settings.json applies as it opens", async ({ page }) => {
	const plain = await openEditor(page, { "a.txt": "a\n" });

	await expect(plain.locator(".part.statusbar")).toBeVisible({ "timeout": 30_000 });

	const own = await openEditor(page, { ".vscode/settings.json": "{ \"workbench.statusBar.visible\": false }\n", "a.txt": "a\n" });

	await expect(own.locator(".part.statusbar")).toBeHidden({ "timeout": 30_000 });
});
