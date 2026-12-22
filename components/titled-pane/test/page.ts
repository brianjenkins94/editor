import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("its body scrolls under a title and over a footer that stay, and its note keeps up", async function() {
	await withPage("titled-pane", async function(_, example) {
		const pane = example("More than fits").locator("titled-pane");
		const list = pane.locator("ol");
		const place = async (text: string) => pane.getByText(text, { "exact": true }).boundingBox();
		const before = [await place("Things to do"), await place("Do them all")];

		assert.ok(await list.evaluate((each) => each.scrollHeight > each.clientHeight));
		assert.ok(before[0].y < before[1].y);

		await list.evaluate((each) => { each.scrollTop = 1000; });

		const scrolled = await list.evaluate((each) => each.scrollTop);

		assert.ok(scrolled > 0);
		assert.deepEqual([await place("Things to do"), await place("Do them all")], before);

		await pane.evaluate((shown) => { shown.setAttribute("note", "61"); });
		assert.equal(await pane.getByText("61", { "exact": true }).isVisible(), true);
		assert.equal(await list.evaluate((each) => each.scrollTop), scrolled);
	});
});
