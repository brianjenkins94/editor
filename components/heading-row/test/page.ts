import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("what can be done is at the heading's end and what's about it under both, and a new heading leaves them be", async function() {
	await withPage("heading-row", async function(page, example) {
		const row = example("A page's").locator("heading-row");
		const [title, action, about] = await Promise.all([
			row.getByRole("heading", { "level": 1 }),
			row.locator("wa-select"),
			row.locator("p")
		].map(async (each) => each.boundingBox()));

		assert.ok(action.x > title.x);
		assert.ok(action.y < title.y + title.height && action.y + action.height > title.y);
		assert.ok(about.y >= title.y + title.height);

		await row.locator("wa-select").click();
		await row.getByText("Last 30 days").click();
		await row.evaluate((shown) => { shown.setAttribute("heading", "Errors in the last 30 days"); });
		assert.equal(await row.getByRole("heading", { "name": "Errors in the last 30 days" }).isVisible(), true);
		assert.equal(await row.locator("p").isVisible(), true);
		assert.equal(await row.locator("wa-select").evaluate((select: HTMLSelectElement) => select.value), "30");

		// One thing of many is named, not a heading.
		const thing = example("One thing of many").locator("heading-row");

		assert.equal(await thing.getByRole("heading").count(), 0);
		assert.equal(await thing.getByText("Firefox on Linux").isVisible(), true);

		// What's under it is quieter, with no class of its own.
		const [name, under] = await Promise.all(["Firefox on Linux", "last used an hour ago"].map(async (text) => thing.getByText(text).evaluate((each) => getComputedStyle(each).color)));

		assert.notEqual(name, under);
	});
});
