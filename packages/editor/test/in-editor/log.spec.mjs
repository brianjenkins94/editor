/**
 * The editor's own log, as a person reads it (extensions/bridge/log-channel.ts, *Developer: Show the Editor's Log*): every
 * context's records in the Output channel "Editor Log" as they come, a span as it ends with its time, under its source —
 * what agents' `logs_query`, `logs_wait` and `spans_query` read from outside. Runs in the editor: Run Spec.
 */
import { expect, test } from "@playwright/test";

import { openEditor, openFile, retype, runCommand } from "./editor.mjs";

test("every context's records in the Output as they come, found by its filter: the workbench's span on a save", async ({ page }) => {
	const workbench = await openEditor(page, { "logged.mjs": "export const a = 1;\n" });

	await runCommand(workbench, "Developer: Show the Editor's Log");

	const output = workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first();


	// (a file opened and saved: the workbench writes it)
	await openFile(workbench, "logged.mjs");
	await retype(workbench, "export const a = 2;\n");
	await runCommand(workbench, "Output: Focus on Output View");

	const filter = workbench.locator(".part.panel .viewpane-filter input").first();

	await filter.fill("[workbench] ←");
	await expect(output).toContainText("[workbench] ← editor.workbench.", { "timeout": 30_000 });

	// (and the app frame's, which collects the rest: what it logs on a save)
	await filter.fill("[host] saved");
	await expect(output).toContainText("[host] saved", { "timeout": 30_000 });
});
