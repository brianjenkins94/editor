import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("a click counts but on one that can't be clicked, whose label is still its tooltip", async function() {
	await withPage("icon-button", async function(_, example) {
		async function clicksOn(name: string) {
			const button = example(name).locator("icon-button");
			const clicks = await hear(button, "click");

			await button.click({ "force": true });

			return (await clicks()).length;
		}

		assert.equal(await clicksOn("Plain"), 1);

		for (const [name, label] of [
			["Can't be clicked", "Profiling isn't available here"],
			["Busy", "Restarting"]
		]) {
			assert.equal(await clicksOn(name), 0, name);
			assert.equal(await example(name).locator("icon-button").getAttribute("title"), label);
		}
	});
});
