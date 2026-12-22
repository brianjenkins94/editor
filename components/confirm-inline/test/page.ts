import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it goes ahead only once it's confirmed, once, and asks no more when it's done or cancelled", async function() {
	await withPage("confirm-inline", async function(_, example) {
		const erase = example("Not asked yet").locator("confirm-inline");
		const said = () => example("Not asked yet").locator("output").textContent();

		await erase.getByText("Erase the disk…").click();
		assert.equal(await said(), "");
		await erase.getByText("Cancel").click();
		assert.equal(await erase.getAttribute("open"), null);
		assert.equal(await said(), "");

		await erase.getByText("Erase the disk…").click();
		assert.match(await erase.textContent(), /gone for good/u);
		await erase.getByText("Erase it").click();
		assert.match(await said(), /^confirm/u);

		await erase.evaluate((asked) => { asked.setAttribute("busy", ""); });
		assert.equal(await erase.locator("wa-button", { "hasText": "Erase it" }).getAttribute("disabled"), "");
		await erase.evaluate((asked) => { asked.removeAttribute("busy"); });
		assert.equal(await erase.getByText("Erase the disk…").isVisible(), true);
	});
});

test("where it asks why, it goes ahead only with that said, and says what went wrong", async function() {
	await withPage("confirm-inline", async function(_, example) {
		const why = example("Asking why").locator("confirm-inline");
		const go = why.locator("wa-button[type='submit']");

		assert.equal(await go.getAttribute("disabled"), "");
		await why.locator("input").fill("a bad deploy");
		await go.click();
		await example("Asking why").locator("output", { "hasText": "confirm \"a bad deploy\"" }).waitFor({ "timeout": 5000 });

		const failed = example("It didn't go ahead");

		assert.equal(await failed.getByText("It can't be reached.").isVisible(), true);
		assert.equal(await failed.getByText("Take it down…").isVisible(), true);
	});
});
