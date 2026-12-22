import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it's picked, opened and discarded apart, and discarded only once it's clicked again", async function() {
	await withPage("file-row", async function(_, example) {
		const fired = (name: string) => example(name).locator("output").textContent();
		const boxOf = (name: string) => example(name).locator("wa-checkbox");

		await boxOf("Left out").click();
		assert.equal(await fired("Left out"), "pick true");
		assert.equal(await boxOf("Partly picked").evaluate((box) => (box as HTMLElement & { "indeterminate": boolean }).indeterminate), true);

		await boxOf("Partly picked").click();
		assert.equal(await fired("Partly picked"), "pick true");
		await example("Partly picked").locator("bdi").click();
		assert.equal(await fired("Partly picked"), "open");

		// Discard shows on the row that's open, or that the pointer is on.
		const discard = example("Open, its path cut short").getByLabel("Discard changes");

		assert.equal(await example("Left out").getByLabel("Discard changes").isVisible(), false);
		assert.equal(await discard.isVisible(), true);

		await discard.click();
		assert.equal(await fired("Open, its path cut short"), "");
		await discard.click();
		assert.equal(await fired("Open, its path cut short"), "discard");
	});
});
