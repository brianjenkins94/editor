import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("a row says how it stands on its line, opens to its body, and its actions act without opening it", async function() {
	await withPage("activity-row", async function(page, example) {
		const row = (name: string) => example(name).locator("activity-row");
		const body = (name: string) => row(name).locator("wa-details > div:not([slot])");

		await page.waitForFunction(() => customElements.get("wa-details") !== undefined);
		assert.equal(await row("Going").locator("wa-spinner").isVisible(), true);
		assert.equal(await row("Passed").locator("wa-spinner").count(), 0);
		assert.equal(await row("Failed").locator("wa-badge[variant=danger]").textContent(), "failed");

		assert.equal(await body("Passed").isVisible(), false);
		await row("Passed").getByText("Build").click();
		await body("Passed").waitFor({ "state": "visible" });
		assert.equal(await row("Passed").getAttribute("open"), "");
		assert.equal(await body("Open").isVisible(), true);

		// By the pointer and by the keyboard.
		const go = row("Waiting on someone").locator("wa-button");
		const clicks = await hear(go, "click");

		await go.click();
		await go.press("Enter");
		assert.equal((await clicks()).length, 2);
		assert.equal(await row("Waiting on someone").getAttribute("open"), null);

		// Its arrow is beside its label, whatever's under them.
		const [arrow, label] = await Promise.all([
			row("Waiting on someone").locator("[part~=icon]"),
			row("Waiting on someone").getByText("Deploy", { "exact": true })
		].map(async (each) => each.boundingBox()));
		const off = Math.abs((arrow.y + arrow.height / 2) - (label.y + label.height / 2));

		assert.ok(off <= 1, String(off));

		// However long its summary, what's at its end is in view, in a narrow page too.
		for (const width of [1280, 360]) {
			await page.setViewportSize({ "width": width, "height": 800 });
			assert.ok(await row("Its summary cut short").getByText("0.1 s").evaluate((note) => note.getBoundingClientRect().right <= innerWidth), String(width));
		}
	});
});
