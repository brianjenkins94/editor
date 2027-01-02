import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("the reader's own is at the line's end and the rest at its start, neither as wide as the line", async function() {
	await withPage("chat-bubble", async function(_, example) {
		const said = example("Each side").locator("chat-bubble");
		const line = await said.first().boundingBox();
		const own = await said.nth(0).locator("wa-callout").boundingBox();
		const other = await said.nth(1).locator("wa-callout").boundingBox();

		assert.equal(Math.abs(own.x + own.width - line.x - line.width) < 2, true);
		assert.equal(Math.abs(other.x - line.x) < 2, true);
		assert.equal(other.width < line.width, true);
	});
});
