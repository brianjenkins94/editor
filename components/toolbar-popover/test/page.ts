import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("its button opens a titled panel, which closes on a click outside or as it's told, and says so each time", async function() {
	await withPage("toolbar-popover", async function(page, example) {
		const branch = example("Closed by what's in it").locator("toolbar-popover");
		const panel = branch.locator("[role=group][aria-label=Branches]");
		const said = async (text: string) => example("Closed by what's in it").locator("output", { "hasText": text }).waitFor({ "timeout": 5000 });

		assert.equal(await panel.isVisible(), false);

		await branch.locator("icon-button").click();
		await said("popover-show");
		await panel.waitFor({ "state": "visible" });
		assert.match(await panel.innerText(), /Branches[\s\S]*main/u);
		assert.equal(await branch.getAttribute("open"), "");

		await branch.getByText("Done").click();
		await said("popover-hide");
		await panel.waitFor({ "state": "hidden" });

		await branch.locator("icon-button").click();
		await said("popover-show");
		await page.locator("h1").click();
		await said("popover-hide");
		assert.equal(await branch.getAttribute("open"), null);

		const own = example("Opened by something of its own");

		assert.equal(await own.locator("icon-button").count(), 0);
		await own.getByText("3 downloading").click();
		await own.getByText("photos.zip").waitFor({ "state": "visible" });
		assert.equal(await own.locator("wa-popover").evaluate((popover) => {
			const [shown, panel] = [popover.shadowRoot.querySelector("[part~=body]"), popover.firstElementChild].map((each) => each.getBoundingClientRect());

			return panel.right <= shown.right;
		}), true);
	});
});
