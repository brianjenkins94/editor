import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("each icon is named by what it does, and says which it is as it's clicked", async function() {
	await withPage("icon-rail", async function(_, example) {
		const rail = example("Two things to show");

		await rail.locator("[title='Expand changes panel']").click();
		assert.equal(await rail.locator("output").textContent(), "choose \"changes\"");
		await rail.locator("[title='Agent']").click();
		assert.equal(await rail.locator("output").textContent(), "choose \"agent\"");
	});
});
