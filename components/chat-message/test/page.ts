import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("each thing said is in its bubble, whose is said once, and how it stands changes in place", async function() {
	await withPage("chat-message", async function(_, example) {
		const messages = example("Two people");
		const ana = messages.getByRole("article", { "name": "Ana Reis" });

		assert.equal(await ana.locator("chat-bubble").count(), 2);
		assert.equal(await ana.getByText("Ana Reis · 9:13").count(), 1);
		assert.equal(await messages.getByRole("article", { "name": "You" }).locator("chat-bubble").getAttribute("own"), "");
		assert.equal(await example("A long answer, with no bubble").locator("chat-bubble").count(), 0);

		const more = example("More on its way").locator("chat-message");

		assert.equal(await more.locator("wa-spinner").isVisible(), true);
		await more.evaluate(function(shown) {
			shown.removeAttribute("busy");
			shown.setAttribute("note", "Edited");
		});
		assert.equal(await more.locator("wa-spinner").count(), 0);
		assert.equal(await more.getByText("Edited").isVisible(), true);
		assert.equal(await more.getByText("Let me look").isVisible(), true);
	});
});
