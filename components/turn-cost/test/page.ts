import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("its line says what was used, wasted and failed, and it opens to each tool, sorted by its amounts", async function() {
	await withPage("turn-cost", async function(page, example) {
		const row = example("A turn").locator("activity-row");
		const table = example("A turn").getByRole("table");

		assert.equal(await row.getAttribute("summary"), "52 calls · 18.2K written · 5.31M read again · 1.55K wasted");
		assert.equal(await row.locator("wa-badge").textContent(), "3 failed");
		assert.equal(await table.isVisible(), false);

		await row.getByText("This turn").click();
		await table.waitFor();
		assert.deepEqual(await table.locator("tbody tr", { "hasText": "Edit" }).locator("td").allTextContents(), ["Edit", "12", "1 (8.3%)", "1.8 s", "400", "5.2K"]);
		assert.equal(await example("A turn").getByText("Wasted: Failed calls").isVisible(), true);

		// (50 ms before 1.3 s, which as text goes after it)
		await table.getByText("Round trip").click();
		assert.deepEqual(await table.locator("tbody td:first-child").allTextContents(), ["Read", "Shell", "Edit"]);

		assert.equal(await example("No tools").locator("activity-row wa-badge").count(), 0);
		assert.equal(await example("Still going").locator("activity-row wa-spinner").count(), 1);
	});
});
