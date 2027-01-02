import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("it stays at its end as more is said, but not once its reader has gone back up", async function() {
	await withPage("chat-log", async function(page, example) {
		const shown = example("A long one");
		const log = shown.getByRole("log", { "name": "The trip" });
		const fromEnd = () => log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

		await page.waitForFunction((element) => element.scrollTop > 0, await log.elementHandle());
		await shown.getByText("Say more").click();
		await shown.getByText("Stop 13 ").waitFor();
		assert.equal(await fromEnd() < 2, true);

		await log.evaluate((element) => { element.scrollTop = 0; });
		const newest = log.getByRole("button", { "name": "The newest" });

		await newest.waitFor();
		await shown.getByText("Say more").click();
		assert.equal(await log.evaluate((element) => element.scrollTop), 0);

		await newest.click();
		assert.equal(await fromEnd() < 2, true);
		await newest.waitFor({ "state": "hidden" });
	});
});
