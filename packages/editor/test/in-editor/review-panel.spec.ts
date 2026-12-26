// The changes panel (shell/git-panel.tsx), as a person has it: the changed files listed, a file's diff opened over the
// editor, one picked and committed, another discarded, over the workbench's git. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { changesPanel, openEditor, openTerminal, READABLE_TERMINAL } from "./editor";

test("changes listed, a diff opened, the picked one committed, another discarded", async ({ page }) => {
	const workbench = await openEditor(page, { "review-a.txt": "a\n", "review-b.txt": "b\n" });
	const { row, all, allChecked, message, commit, outcome } = await changesPanel(page);

	await expect(row("review-a.txt")).toBeVisible({ "timeout": 60_000 });
	await expect(row("review-b.txt")).toBeVisible();

	// Only review-a.txt picked: everything off (every change is, to begin with), then it on.
	await expect(allChecked).toBeChecked();
	await all.click();
	await expect(allChecked).not.toBeChecked();
	await row("review-a.txt").locator("wa-checkbox").click();
	await message.fill("from the review panel");
	await commit.click();

	await expect(row("review-a.txt")).toHaveCount(0, { "timeout": 60_000 });
	await expect(row("review-b.txt")).toBeVisible();
	await expect(outcome).toHaveText(/^Committed [0-9a-f]{7}, not pushed/u, { "timeout": 30_000 });

	// A row opened shows its diff over the editor.
	await row("review-b.txt").locator("bdi").click();
	await expect(page.locator("icon-button[label='Close diff']")).toBeVisible({ "timeout": 30_000 });

	// Discard shows on the row that's open, and asks once more before it does (the button arms, then fires).
	await row("review-b.txt").getByLabel("Discard changes").click();
	await row("review-b.txt").getByLabel("Discard changes").click();
	await expect(row("review-b.txt")).toHaveCount(0, { "timeout": 30_000 });
	await expect(workbench.locator("[role='treeitem'][aria-label='review-b.txt']")).toHaveCount(0, { "timeout": 30_000 });
	await expect(workbench.locator("[role='treeitem'][aria-label='review-a.txt']")).toHaveCount(1);
});

test("with every change turned off, a file that changes since is listed off, and the one picked stays the only one", async ({ page }) => {
	const workbench = await openEditor(page, { ...READABLE_TERMINAL, "review-d.txt": "d\n" });
	const { row, all, allChecked } = await changesPanel(page);
	const picked = (name) => row(name).locator("wa-checkbox input");

	await expect(row("review-d.txt")).toBeVisible({ "timeout": 60_000 });
	await expect(allChecked).toBeChecked();
	await all.click();
	await expect(allChecked).not.toBeChecked();
	await row("review-d.txt").locator("wa-checkbox").click();

	const terminal = await openTerminal(workbench);

	await terminal.input.pressSequentially("echo e > review-e.txt\n");
	await expect(row("review-e.txt")).toBeVisible({ "timeout": 30_000 });
	await expect(picked("review-e.txt")).not.toBeChecked();
	await expect(picked("review-d.txt")).toBeChecked();
});

test("a file .gitignore comes to ignore leaves the list, as git status leaves it out", async ({ page }) => {
	const workbench = await openEditor(page, { ...READABLE_TERMINAL, "review-c.log": "c\n" });
	const { row } = await changesPanel(page);

	await expect(row("review-c.log")).toBeVisible({ "timeout": 60_000 });

	const terminal = await openTerminal(workbench);

	await terminal.input.pressSequentially("echo '*.log' >> .gitignore\n");
	await expect(row("review-c.log")).toHaveCount(0, { "timeout": 30_000 });
});
