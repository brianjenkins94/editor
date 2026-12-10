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

	const until = Date.now() + 60_000;
	const carried = async () => /spanId|B\)\s*\{/u.test(await output.textContent() ?? "");

	for (let saves = 1; !await carried(); saves += 1) {
		if (Date.now() > until) {
			throw new Error(`No message showed what it carried, after ${String(saves - 1)} saves.`);
		}

		const filter = workbench.locator(".part.panel .viewpane-filter input").first();

		await retype(workbench, `# Notes, ${String(saves)}\n`);
		await runCommand(workbench, "Output: Focus on Output View");
		await filter.fill("");
		await filter.fill("spanId");
		await page.waitForTimeout(2000);
	}
});
