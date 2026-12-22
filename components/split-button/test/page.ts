import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("the button and each way in its menu are choices, but not while it's off or at work", async function() {
	await withPage("split-button", async function(_, example) {
		const allow = example("Three other ways");
		const said = () => allow.locator("output").textContent();

		await allow.locator("wa-button").first().click();
		assert.equal(await said(), "choose -1");
		await allow.getByRole("button", { "name": "Allow: for how long" }).click();
		await allow.getByRole("menuitem", { "name": "Always" }).click();
		assert.equal(await said(), "choose 1");

		// With no other way there's no menu.
		assert.equal(await example("No other way").locator("wa-dropdown").count(), 0);

		for (const name of ["At work", "Off"]) {
			const buttons = await example(name).locator("wa-button").all();

			assert.equal(buttons.length, 2);

			for (const button of buttons) {
				await button.click({ "force": true });
			}

			assert.equal(await example(name).locator("output").textContent(), "", name);
		}
	});
});
