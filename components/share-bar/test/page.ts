import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("each part is as long as its share, and the whole is said for who can't see it", async function() {
	await withPage("share-bar", async function(page, example) {
		const bar = page.getByRole("img", { "name": "Words. To read: 30, Plain: 50, Dimmed: 20" });
		const widths = await bar.locator("rect").evaluateAll((parts) => parts.map((part) => part.getBoundingClientRect().width));
		const whole = (await bar.boundingBox()).width;

		assert.deepEqual(widths.map((width) => Math.round(width / whole * 100)), [30, 50, 20]);
		assert.equal(new Set(await bar.locator("rect").evaluateAll((parts) => parts.map((part) => getComputedStyle(part).fill))).size, 3);
		assert.equal(await example("Nothing yet").getByRole("img").locator("rect").count(), 0);
	});
});
