/**
 * Your edits since the last commit (workbench/edit-history.ts, the BABLR worker's editGroups, shell/git-panel.tsx), as a
 * person has them: a file's bursts of typing are kept, and under its row in the changes panel, Your edits shows the code
 * each touched, the same after a reload. Runs in the editor: test/in-editor.mjs.
 */
import { expect, test } from "@playwright/test";

import { codeOf, commitAll, openEditor, openFile } from "./editor.mjs";

/** To the start of `line` from the first, as arrows take it on any platform (the end of a file is Ctrl+End on Linux,
 *  Cmd+Down on a Mac: `ControlOrMeta+End` there does nothing, and the typing went in at the top). */
async function toLine(workbench, line) {
	for (let at = 1; at < line; at += 1) {
		await codeOf(workbench).press("ArrowDown");
	}
}

/** The changes panel's Your edits for `file`, opened: its chunks. */
async function yourEdits(page, file) {
	const panel = page.locator(".gp");

	if (!await panel.isVisible()) {
		await page.locator("wa-button[aria-label='Toggle changes panel']").click();
	}

	// (the file's row comes with git's status, and its Your edits with its edits read: on CI, later than a click's 5 s)
	await page.locator(".gp-file", { "hasText": file }).locator("wa-button[aria-label='Your edits']").click({ "timeout": 60_000 });

	return page.locator(".gp-chunks");
}

test("a file's bursts of typing are kept, and Your edits shows the code each touched, after a reload too", async ({ page }) => {
	await openEditor(page, { "program.ts": "const start = 1;\n" });

	const workbench = page.frameLocator("iframe[title='editor']").frameLocator("iframe");

	await openFile(workbench, "program.ts");

	// Two bursts, a pause between them (a burst ends when the typing does), then saved.
	await toLine(workbench, 2);
	await codeOf(workbench).pressSequentially("const total = start + 1;\n");
	await page.waitForTimeout(1500);
	await codeOf(workbench).pressSequentially("const doubled = total * 2;\n");
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 30_000 });

	const chunks = await yourEdits(page, "program.ts");

	await expect(chunks).toContainText("total", { "timeout": 60_000 });
	await expect(chunks).toContainText("doubled");
	await expect(chunks).toContainText(/\d+ edits/u);

	// Kept: the same after a reload (its own address again, without the files it was seeded with).
	const again = new URL(await page.url());

	again.searchParams.delete("seed");
	await page.goto(again.href);
	await expect(workbench.getByRole("treeitem").first()).toBeVisible({ "timeout": 120_000 });
	await expect(await yourEdits(page, "program.ts")).toContainText("doubled", { "timeout": 60_000 });
});

test("any text file's edits are there too, grouped by the lines they changed", async ({ page }) => {
	await openEditor(page, { "notes.md": "# Notes\n\nfirst\n" });
	// (committed, so only the typing is an edit: a file no commit has is all edits, its first line their label)
	await commitAll(page, "notes");

	const workbench = page.frameLocator("iframe[title='editor']").frameLocator("iframe");

	await openFile(workbench, "notes.md");
	await toLine(workbench, 4);
	await codeOf(workbench).pressSequentially("second, typed here\n");
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 30_000 });

	const chunks = await yourEdits(page, "notes.md");

	await expect(chunks).toContainText("second, typed here", { "timeout": 60_000 });
	await expect(chunks).toContainText("lines");
	await expect(chunks).toContainText(/L4$/u);
});

test("a burst that only changed whitespace or comments is folded, and not counted as an edit", async ({ page }) => {
	await openEditor(page, { "tidy.ts": "const value = 1;\n\nconst kept = 2;\n" });
	await commitAll(page, "tidy");

	const workbench = page.frameLocator("iframe[title='editor']").frameLocator("iframe");

	await openFile(workbench, "tidy.ts");
	await codeOf(workbench).press("ControlOrMeta+Home");
	await codeOf(workbench).pressSequentially("const other = 3;\n");
	await page.waitForTimeout(1500);
	// (on the blank line: an Enter inside a comment would carry `//` onto the next line, commenting it out)
	await codeOf(workbench).press("ArrowDown");
	await codeOf(workbench).pressSequentially("// why");
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 30_000 });

	const chunks = await yourEdits(page, "tidy.ts");

	await expect(chunks).toContainText("other", { "timeout": 60_000 });
	await expect(chunks).toContainText("1 edit · 1 cosmetic");
	await expect(chunks).not.toContainText("// why");
	await chunks.getByRole("button", { "name": /cosmetic edit/u }).click();
	await expect(chunks).toContainText("// why");
});
