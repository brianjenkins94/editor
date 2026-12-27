import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("a line keeps its place and width whatever it says, with its end in view", async function() {
	await withPage("activity-line", async function(page, example) {
		const line = (name: string) => example(name).locator("activity-line");
		const boxes = async () => Promise.all((await page.locator("activity-line").all()).map(async (each) => each.boundingBox()));

		await page.waitForFunction(() => customElements.get("wa-progress-bar") !== undefined);
		await line("Longer than it has room for").getByText("1 for you").waitFor();

		for (const width of [1280, 360]) {
			await page.setViewportSize({ "width": width, "height": 800 });
			assert.equal(new Set((await boxes()).map((box) => `${String(box.width)} by ${String(box.height)}`)).size, 1);

			const end = await line("Longer than it has room for").getByText("1 for you").boundingBox();
			const text = await line("Longer than it has room for").getByText("Testing what").boundingBox();
			const note = await line("Longer than it has room for").getByText("3 more").boundingBox();
			const whole = await line("Longer than it has room for").boundingBox();

			assert.ok(text.x + text.width <= note.x, String(width));
			assert.ok(end.x + end.width <= whole.x + whole.width, String(width));
		}

		assert.equal(await line("Going").locator("wa-spinner").isVisible(), true);
		assert.equal(await line("The last one done").locator("wa-spinner").count(), 0);
		assert.equal(await line("The last one done").locator("wa-icon").isVisible(), true);

		const clicks = await hear(line("Going"), "click");

		await line("Going").locator("wa-button").press("Enter");
		assert.equal((await clicks()).length, 1);
	});
});
