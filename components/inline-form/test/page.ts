import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("what's in it is sent by its button or Enter, never empty nor while it's busy, and what went wrong is under it", async function() {
	await withPage("inline-form", async function(_, example) {
		const form = (name: string) => example(name).locator("inline-form");
		const said = async (name: string, text: string) => example(name).locator("output").getByText(text, { "exact": true }).waitFor({ "timeout": 5000 });
		const names = form("Empty");
		const field = names.locator("wa-input input");
		const sent = await hear(names, "send");

		await field.press("Enter");
		assert.deepEqual(await sent(), []);
		assert.equal(await names.locator("wa-button").getAttribute("disabled"), "");

		await field.fill(" ann ");
		await names.locator("wa-button").click();
		await said("Empty", "send \"ann\"");
		await names.evaluate((shown: HTMLElementTagNameMap["inline-form"]) => { shown.value = ""; });
		assert.equal(await field.inputValue(), "");

		await field.fill("bob");
		await field.press("Enter");
		await said("Empty", "send \"bob\"");

		// What went wrong is said under what was typed, which stays.
		await names.evaluate((shown) => { shown.setAttribute("problem", "There's a bob already."); });
		await names.locator("status-line", { "hasText": "There's a bob already." }).waitFor({ "timeout": 5000 });
		assert.equal(await field.inputValue(), "bob");
		assert.equal(await form("It went wrong").getByText("A name has no spaces.").isVisible(), true);

		const busy = await hear(form("Being sent"), "send");

		await form("Being sent").evaluate((shown) => { shown.querySelector("form").requestSubmit(); });
		assert.deepEqual(await busy(), []);
		assert.equal(await form("Not now").locator("wa-button").getAttribute("disabled"), "");

		// With no button, Enter sends it.
		const bar = form("No button, its label only said");

		assert.equal(await bar.locator("wa-button").count(), 0);
		assert.equal(await bar.getByText("Address", { "exact": true }).count(), 0);
		await bar.locator("input").fill("/about");
		await bar.locator("input").press("Enter");
		await said("No button, its label only said", "send \"/about\"");

		// What isn't an address isn't sent as one.
		const address = form("An email address");

		await address.locator("input").fill("ann");
		await address.locator("wa-button").click();
		assert.equal(await address.evaluate((shown) => shown.querySelector("form").checkValidity()), false);
		assert.equal(await example("An email address").locator("output").textContent(), "");

		const lines = form("More than a line");

		await lines.locator("textarea").fill("one");
		await lines.locator("textarea").press("End");
		await lines.locator("textarea").press("Enter");
		await lines.locator("textarea").pressSequentially("two");
		await lines.locator("wa-button").click();
		await said("More than a line", "send \"one\\ntwo\"");
	});
});
