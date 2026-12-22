import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("a window is dragged by its title, collapses to its bar, and is where it was left when its page is opened again", async function() {
	await withPage("app-window", async function(page, example) {
		const shown = example("A window, kept where it's left").locator("app-window");
		const body = shown.getByText("Its body.");
		const title = shown.locator(".app-window-title");
		const from = await shown.boundingBox();
		const grip = await title.boundingBox();

		await page.mouse.move(grip.x + 20, grip.y + 5);
		await page.mouse.down();
		await page.mouse.move(grip.x + 120, grip.y + 65, { "steps": 4 });
		await page.mouse.up();

		const to = await shown.boundingBox();

		assert.deepEqual([to.x - from.x, to.y - from.y].map(Math.round), [100, 60]);

		await shown.locator("icon-button[label=Collapse]").click();
		assert.equal(await shown.getAttribute("collapsed"), "");
		assert.ok((await shown.boundingBox()).height < from.height / 2);

		await page.reload();
		await shown.and(page.locator("[collapsed]")).waitFor();

		const again = await shown.boundingBox();

		assert.deepEqual([again.x, again.y].map(Math.round), [to.x, to.y].map(Math.round));
		assert.equal(await body.count(), 1);
	});
});
