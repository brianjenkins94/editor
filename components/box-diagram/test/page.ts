import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";

test("choosing a box makes its links stand out and say what they are, and choosing it again lets it go", async function() {
	await withPage("box-diagram", async function(page, example) {
		const diagram = example("None chosen");
		const box = (name: string) => diagram.getByRole("button", { "name": name, "exact": true });
		const standing = (name = "None chosen") => example(name).locator("[data-link][opacity='1']").evaluateAll((links) => links.map((link) => link.getAttribute("data-link")));
		const chosen = await hear(diagram.locator("box-diagram"), "choose");

		assert.equal((await standing()).length, 4);
		await box("api").click();
		assert.deepEqual(await standing(), ["app api", "api d1"]);
		assert.equal(await diagram.getByText("DPoP").count(), 1);
		assert.equal(await diagram.getByText("redirects").count(), 0);

		// By keyboard too, whose focus stays on the box as it's drawn again.
		await page.keyboard.press("Enter");
		assert.equal((await standing()).length, 4);
		await page.keyboard.press("Enter");
		assert.equal(await box("api").getAttribute("aria-pressed"), "true");
		assert.deepEqual(await chosen(), ["api", null, "api"]);

		// A line too long for its box is whole in its tooltip.
		assert.ok((await box("api").locator("title").textContent()).includes("every one of them audited"));

		// One can be chosen from the start.
		assert.equal((await standing("One chosen")).length, 2);
	});
});
