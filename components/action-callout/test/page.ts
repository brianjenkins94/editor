import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("what needs deciding is settled once, by its button's value, until it asks again", async function() {
	await withPage("action-callout", async function(_, example) {
		const asks = example("Asks");
		const said = () => asks.locator("output").textContent();

		await asks.getByText("Keep both").click();
		assert.equal(await said(), "choose \"keep\"");
		assert.equal(await asks.locator("action-callout").getAttribute("choice"), "keep");
		await asks.getByText("Replace", { "exact": true }).click({ "force": true });
		assert.equal(await said(), "choose \"keep\"");

		await asks.locator("action-callout").evaluate((callout) => { callout.removeAttribute("choice"); });
		await asks.getByText("Replace", { "exact": true }).click();
		assert.equal(await said(), "choose \"replace\"");

		// One that's settled already takes no click.
		await example("Settled").locator("wa-button").click({ "force": true });
		assert.equal(await example("Settled").locator("output").textContent(), "");

		// Its choices as data are buttons as those are.
		const data = example("Its choices given as data");

		await data.getByText("Deny").click();
		assert.equal(await data.locator("output").textContent(), "choose \"deny\"");
		assert.equal(await data.locator("wa-button[disabled]").count(), 2);
	});
});
