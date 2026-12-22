import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it says how many of what, not yet or by now, and goes there where it's a link", async function() {
	await withPage("stat-card", async function(page, example) {
		const unknown = example("Not known yet").locator("stat-card");

		assert.match(await unknown.innerText(), /Live sign-ins\s+…/u);
		await unknown.evaluate((card) => { card.setAttribute("value", "12"); });
		assert.match(await unknown.innerText(), /Live sign-ins\s+12/u);

		assert.equal(await page.getByRole("link").count(), 1);
		await page.getByText("1,204").click();
		assert.equal(new URL(page.url()).hash, "#users");
	});
});
