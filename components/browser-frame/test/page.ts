import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("a typed address is somewhere to go, and what's docked shares the frame with its page", async function() {
	await withPage("browser-frame", async function(page, example) {
		const site = example("It goes where it's told").locator("browser-frame");
		const bar = site.locator("wa-input[aria-label='Address'] input");

		assert.equal(await bar.inputValue(), "localhost:3000/");
		await bar.fill("about");
		await bar.press("Enter");
		await site.frameLocator("iframe").getByText("about").waitFor();
		await page.waitForFunction(() => document.querySelector("browser-frame").getAttribute("address") === "localhost:3000/about");
		assert.equal(await bar.inputValue(), "localhost:3000/about");

		const bare = example("No address, and something docked").locator("browser-frame");
		const [shown, docked] = await Promise.all([
			bare.locator("iframe").boundingBox(),
			bare.getByText("Docked").boundingBox()
		]);

		assert.equal(await bare.locator("inline-form").count(), 0);
		assert.ok(docked.y >= shown.y + shown.height - 1);
	});
});
