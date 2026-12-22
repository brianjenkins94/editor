import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it says how it went as that changes, an alert only when it failed, and takes no room with nothing to say", async function() {
	await withPage("status-line", async function(_, example) {
		const live = example("Nothing to say").locator("status-line");
		const say = async (text: string, variant: string) => live.evaluate(function(line, [now, how]) {
			line.setAttribute("text", now);
			line.setAttribute("variant", how);
		}, [text, variant]);
		const color = async () => live.evaluate((each) => getComputedStyle(each).color);

		assert.equal(await live.isVisible(), false);

		await say("Saved.", "success");
		assert.equal(await live.textContent(), "Saved.");
		assert.equal(await live.getAttribute("role"), "status");

		const succeeded = await color();

		await say("The disk is full.", "danger");
		assert.equal(await live.textContent(), "The disk is full.");
		assert.equal(await live.getAttribute("role"), "alert");
		assert.notEqual(await color(), succeeded);

		await live.evaluate((line) => { line.removeAttribute("text"); });
		assert.equal(await live.isVisible(), false);
	});
});
