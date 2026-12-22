import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("a column lights in every row it's in, a value is whole once its row is open, and one that can be picked says it was", async function() {
	await withPage("value-row", async function(page, example) {
		const lines = example("Two lines, a column for each time round");
		const [name, total] = [
			lines.locator("value-row").first(),
			lines.locator("value-row").last()
		];

		await name.getByText("beatrice").hover();
		assert.deepEqual(await page.locator("value-row [data-lit]").allTextContents(), ["\"beatrice\"", "11"]);
		await page.locator("h1").hover();
		assert.equal(await page.locator("value-row [data-lit], value-row[lit]").count(), 0);

		const height = async (shown: string) => (await example(shown).locator("value-row").boundingBox()).height;

		assert.ok(await height("Open, so whole") > await height("Cut short") * 1.5, "open, it wraps");

		const [named, totalled] = [await hear(name, "pick"), await hear(total, "pick")];

		await name.getByText("ann").focus();
		await page.keyboard.press("Enter");
		await total.getByText("13").click();
		assert.deepEqual(await named(), [
			{ "part": "cells", "index": 0 }
		]);
		assert.deepEqual(await totalled(), []);

		const call = example("Which call, and what it was given");

		await call.getByRole("button", { "name": "›" }).click();
		assert.equal(await call.locator("output").textContent(), "pick {\"part\":\"lead\",\"index\":2}");

		// What can be done about it shows on its hover.
		const wrote = example("Something to do about it").locator("value-row");

		assert.equal(await wrote.getByText("Allow").isVisible(), false);
		await wrote.hover();
		assert.equal(await wrote.getByText("Allow").isVisible(), true);
	});
});
