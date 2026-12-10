// An extension an address names (?extension=), as a person meets it: it waits for them to say to load it, and an address
// they've loaded before loads without asking. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { openEditor, runCommand } from "./editor.mjs";

test("an extension an address names isn't fetched until the person loads it, and next time loads without asking", async ({ page }) => {
	// (under the page's /__test-api/, which only a test's routes answer: coi-serviceworker.js)
	const base = `/__test-api/extensions/${crypto.randomUUID()}/`;
	const fetched = [];

	await page.route(`**${base}**`, async function(route) {
		fetched.push(route.request().url());
		await route.fulfill({ "status": 404, "body": "" });
	});

	const workbench = await openEditor(page, { "notes.md": "notes\n" }, { "extension": base });
	// (the modal: a notification is a dialog too, to a screen reader)
	const dialog = workbench.locator(".monaco-dialog-box");

	await expect(dialog).toContainText(`${base}?`);
	expect(fetched).toEqual([]);

	await dialog.getByRole("button", { "name": "Load", "exact": true }).click();
	await expect(workbench.getByText("its package.json answered 404").last()).toBeVisible();
	expect(fetched.map((url) => new URL(url).pathname)).toEqual([`${base}package.json`]);

	// (the same editor, reloaded: another instance is another editor, which hasn't loaded it)
	await runCommand(workbench, "Developer: Reload Window");
	for (const started = Date.now(); fetched.length < 2 && Date.now() - started < 60_000;) {
		await new Promise(function(resolve) {
			setTimeout(resolve, 250);
		});
	}

	expect(fetched.length).toBe(2);
	await expect(workbench.getByText("its package.json answered 404").last()).toBeVisible();
	await expect(dialog).toHaveCount(0);
});
