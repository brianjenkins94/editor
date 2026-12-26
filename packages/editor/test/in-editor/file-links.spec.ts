/**
 * A link to a file and what's selected in it (workbench/file-links.ts): copied from the editor, and opened by the address.
 * Runs in the editor: Run File.
 */
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, runCommand } from "./editor";

const FILES = { "README.md": "# here\n", "src/page.ts": "const one = 1;\nconst two = 2;\nconst three = 3;\nconst four = 4;\n" };

test("a link copied from a selection opens the file there, by a click on it or as the editor loads", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const place = workbench.locator(".statusbar-item", { "hasText": /Ln \d/u });

	await openFile(workbench, "src/page.ts");
	await codeOf(workbench).press("ControlOrMeta+Home");
	await codeOf(workbench).press("ArrowDown");
	await codeOf(workbench).press("Shift+ArrowDown");
	await codeOf(workbench).press("Shift+ArrowDown");
	// (a clipboard of its own: the browser's is the person's, and a window behind another waits on it for good)
	await workbench.locator("body").evaluate((body) => {
		body.ownerDocument.defaultView.navigator.clipboard.writeText = async (text) => { body.setAttribute("data-copied", text); };
	});
	await runCommand(workbench, "Files: Copy Link to Selection");
	await expect(workbench.locator("body")).toHaveAttribute("data-copied", `${await page.evaluate(() => location.origin + location.pathname)}#/src/page.ts:2-3`, { "timeout": 30_000 });

	// Followed from another file: the hash changes, and nothing's loaded again.
	await openFile(workbench, "README.md");
	await page.evaluate(() => { location.hash = "#/src/page.ts:2-3"; });
	await expect(workbench.locator(".tab.active", { "hasText": "page.ts" })).toBeVisible({ "timeout": 30_000 });
	await expect(place).toContainText("Ln 3, Col 17 (31 selected)");

	// Opened anew, at characters.
	await openEditor(page, FILES, { "hash": "#/src/page.ts:4:7-4:11" });
	await expect(place).toContainText("Ln 4, Col 11 (4 selected)", { "timeout": 60_000 });
});
