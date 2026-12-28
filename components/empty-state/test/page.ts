import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it says what's missing and why, over what can be done about it, which stays its own as it says something else", async function() {
	await withPage("empty-state", async function(_, example) {
		const none = example("With a button").locator("empty-state");
		const button = none.locator("wa-button");
		const above = async () => (await none.getByText("An album").boundingBox()).y < (await button.boundingBox()).y;

		assert.equal(await none.locator("wa-icon[name=inbox]").isVisible(), true);
		assert.equal(await none.getByText("No albums").isVisible(), true);
		assert.equal(await above(), true);

		await none.evaluate((shown) => { shown.setAttribute("heading", "No albums yet"); });
		assert.equal(await none.getByText("No albums yet").isVisible(), true);
		assert.equal(await button.count(), 1);
		assert.equal(await above(), true);

		// What's given for its picture is in the icon's place, over what it says.
		const people = example("With people").locator("empty-state");

		assert.equal(await people.locator("wa-icon[name=inbox]").count(), 0);
		assert.equal((await people.getByRole("img", { "name": "Tom Mora" }).boundingBox()).y < (await people.getByText("Nobody's here yet").boundingBox()).y, true);

		assert.equal(await example("Only what's missing").locator("empty-state").innerText(), "No results");
	});
});
