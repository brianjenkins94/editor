import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("each detail is under its name, one that comes later too, and a name that changes is changed", async function() {
	await withPage("detail-list", async function(_, example) {
		const parcel = example("A parcel").getByRole("list", { "name": "The parcel" });
		const details = parcel.getByRole("listitem");

		assert.equal(await details.count(), 5);
		assert.equal(await details.nth(1).innerText(), "Carrier\nNorthline");

		await parcel.evaluate(function(list) {
			const late = document.createElement("div");

			late.dataset["label"] = "Signed for by";
			late.textContent = "A neighbour";
			list.append(late);
			(list.children[1] as HTMLElement).dataset["label"] = "Carried by";
		});
		await details.nth(5).waitFor();
		assert.equal(await details.nth(5).innerText(), "Signed for by\nA neighbour");
		assert.equal(await details.nth(1).innerText(), "Carried by\nNorthline");
	});
});
