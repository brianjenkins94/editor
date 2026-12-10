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

	// What one carried: the log of a file saved, which the workbench sends to the page that collects it. The Output is
	// filtered to what only a log's record has, and shows a few rows of it, its start or its end. Saved until it shows: one
	// sent before the workbench has heard to capture carries nothing.
	await openFile(workbench, "notes.md");

	await runCommand(workbench, "Output: Focus on Output View");

	const filter = workbench.locator(".part.panel .viewpane-filter input").first();
	const carried = async () => expect(output).toContainText(/spanId|B\)\s*\{/u, { "timeout": 10_000 });

	for (let saves = 1; saves <= 5; saves += 1) {
		await retype(workbench, `# Notes, ${String(saves)}\n`);
		await filter.fill("spanId");

		if (await carried().then(() => true, () => false)) {
			return;
		}

		await filter.fill("");
	}

	await carried();
});

test("what the editor measures of itself, in the status bar from when it's asked for until it's clicked", async ({ page }) => {
	const workbench = await openEditor(page, { "notes.md": "# Notes" });
	const shown = workbench.locator(".statusbar-item", { "hasText": "in long frames" });

	await runCommand(workbench, "Developer: Show the Editor's Performance");
	await expect(shown).toBeVisible({ "timeout": 30_000 });
	await shown.hover();
	await expect(workbench.locator(".monaco-hover", { "hasText": "shell:longFrames" })).toBeVisible({ "timeout": 30_000 });
	await shown.click();
	await expect(shown).toHaveCount(0, { "timeout": 10_000 });
});
