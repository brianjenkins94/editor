import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it says it's loading, what went wrong or that there's nothing, and keeps what came while it's read again", async function() {
	await withPage("async-view", async function(_, example) {
		const view = example("Loading").locator("async-view");
		const spinner = view.locator("wa-spinner");

		assert.equal(await spinner.isVisible(), true);
		await view.evaluate(function(shown) {
			shown.removeAttribute("busy");
			shown.append(Object.assign(document.createElement("p"), { "textContent": "Read" }));
		});
		assert.equal(await spinner.count(), 0);
		assert.equal(await view.innerText(), "Read");

		await view.evaluate((shown) => { shown.setAttribute("busy", ""); });
		assert.equal(await spinner.isVisible(), true);
		assert.equal(await view.getByText("Read").isVisible(), true);

		await view.evaluate(function(shown) {
			shown.removeAttribute("busy");
			shown.setAttribute("problem", "Couldn't load this.");
		});
		assert.equal(await spinner.count(), 0);
		assert.equal(await view.getByRole("alert").innerText(), "Couldn't load this.");

		assert.equal(await example("There's nothing").locator("async-view").innerText(), "None yet.");

		const page = example("There's nothing on a whole page").locator("async-view");

		assert.equal(await page.locator("wa-icon[name=inbox]").isVisible(), true);
		assert.equal(await page.getByText("Nothing open").isVisible(), true);
		assert.equal(await page.getByText("What's been dealt with is under Closed.").isVisible(), true);

		assert.equal(await example("It failed").locator("async-view").innerText(), "Your roles don't include this.");
	});
});
