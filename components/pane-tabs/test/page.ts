import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("one view and one run are shown, and choosing another says which, by click or arrow keys", async function() {
	await withPage("pane-tabs", async function(page, example) {
		const tabs = page.locator("pane-tabs");
		const said = () => example("Three views and four runs").locator("output").textContent();

		assert.equal(await page.getByRole("radio", { "name": "Margin" }).getAttribute("aria-checked"), "true");
		await page.getByRole("radio", { "name": "Steps" }).click();
		assert.equal(await said(), "view \"steps\"");
		assert.equal(await page.getByRole("radio", { "name": "Steps" }).getAttribute("aria-checked"), "true");
		await page.keyboard.press("ArrowLeft");
		assert.equal(await said(), "view \"margin\"");

		// The one shown already is no choice.
		const runs = await hear(tabs, "run");

		await page.locator("icon-button[label='Run at 9:10']").click();
		await page.locator("icon-button[label='Run at 9:02: crashed']").click();
		assert.deepEqual(await runs(), ["1"]);
		assert.equal(await page.locator("icon-button[aria-current='true']").getAttribute("label"), "Run at 9:02: crashed");
	});
});
