import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("a badge says it of what's beside it, whose lines all stay beside the badge, in a narrow pane too", async function() {
	await withPage("badge-line", async function(page, example) {
		const line = example("What kind of thing it is").locator("badge-line");

		await page.setViewportSize({ "width": 300, "height": 800 });

		const [badge, text] = await Promise.all([
			line.locator("wa-badge"),
			line.getByText("Is a copy kept")
		].map(async (each) => each.boundingBox()));

		assert.ok(text.height > 3 * badge.height);
		assert.ok(text.x >= badge.x + badge.width);
		assert.ok(text.x + text.width <= 300);
		assert.ok(Math.abs(text.y - badge.y) < badge.height);

		// What it says keeps up.
		await line.evaluate((shown) => { shown.setAttribute("badge", "decided"); });
		assert.equal(await line.locator("wa-badge").textContent(), "decided");
	});
});
