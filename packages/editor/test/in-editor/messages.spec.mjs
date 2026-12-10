/**
 * The messages between the editor's contexts, as a person reads them (extensions/bridge/message-channel.ts, *Developer:
 * Show the Editor's Messages*): each one sampled, from and to, what it was, and what it carried — payload capture on
 * while it shows, as agents' `payloads_capture` turns it on. Runs in the editor: Run Spec.
 */
import { expect, test } from "@playwright/test";

import { openEditor, openFile, retype, runCommand } from "./editor.mjs";

test("the messages between the editor's contexts in the Output as they come, with what each carried", async ({ page }) => {
	const workbench = await openEditor(page, { "notes.md": "# Notes\n" });

	await runCommand(workbench, "Developer: Show the Editor's Messages");

	const output = workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first();

	await expect(output).toContainText(" → ", { "timeout": 30_000 });

	// (a file saved: the workbench's log of it goes to the page that collects it, found by the Output's filter, its record
	// wrapped past the panel's few rows, so it's known by its end)
	await openFile(workbench, "notes.md");
	await retype(workbench, "# Notes, again\n");
	await runCommand(workbench, "Output: Focus on Output View");
	await workbench.locator(".part.panel .viewpane-filter input").first().fill("$sys.log");
	await expect(output).toContainText("spanId", { "timeout": 30_000 });
});
