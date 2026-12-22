import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("long text shows its first lines, all of them once asked, and its first again", async function() {
	await withPage("clipped-text", async function(_, example) {
		const long = example("Cut short");
		const lines = async () => (await long.locator("pre").textContent()).split("\n").length;

		assert.equal(await lines(), 5);
		await long.getByText("Show all 30 lines").click();
		assert.equal(await lines(), 30);
		await long.getByText("Show less").click();
		assert.equal(await lines(), 5);

		// Text with nothing worth hiding has no button.
		for (const name of ["One line over, so whole", "Short", "With no label"]) {
			assert.equal(await example(name).locator("pre").count(), 1, name);
			assert.equal(await example(name).locator("wa-button").count(), 0, name);
		}

		assert.equal(await example("One line over, so whole").locator("pre").textContent(), "One\nTwo\nThree");
	});
});
