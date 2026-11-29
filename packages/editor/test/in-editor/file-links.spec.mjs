/**
 * Links to a file's lines, as a person follows and makes them: an address whose hash is #/linked.mjs:2-3 opens the file with
 * those lines selected, and Copy Link to Selection makes one. Runs in the editor: test/in-editor.mjs.
 */
import { expect, test } from "@playwright/test";

import { openEditor, runCommand } from "./editor.mjs";

const files = { ".vscode/settings.json": "{ \"run.liveRuns\": false }\n", "linked.mjs": "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n" };

test("a link to lines opens its file with them selected, and a selection copies as a link", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const address = new URL(await page.url());

	address.hash = "/linked.mjs:2-3";
	await page.goto(address.href);

	await expect(workbench.locator(".tab.active", { "hasText": "linked.mjs" }).first()).toBeVisible({ "timeout": 30_000 });
	await expect(workbench.locator(".statusbar-item", { "hasText": "(45 selected)" }).first()).toBeVisible({ "timeout": 15_000 });

	await runCommand(workbench, "Files: Copy Link to Selection");
	await expect(workbench.locator(".notification-list-item-message", { "hasText": "Copied a link to linked.mjs:2-3" }).first()).toBeVisible({ "timeout": 15_000 });
});
