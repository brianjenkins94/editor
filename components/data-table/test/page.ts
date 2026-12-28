import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

test("a table says it has no rows until one comes, wherever it is in loading or failing", async function() {
	await withPage("data-table", async function(_, example) {
		const cities = example("No rows").locator("data-table");
		const table = cities.getByRole("table", { "name": "Cities" });

		assert.equal(await cities.innerText(), "No cities yet.");
		assert.equal(await table.isVisible(), false);

		await cities.evaluate((shown) => { shown.querySelector("tbody").insertRow().insertCell().textContent = "Lisbon"; });
		await table.waitFor();
		assert.equal(await cities.getByText("No cities yet.").count(), 0);

		await cities.evaluate((shown) => { shown.querySelector("tbody").deleteRow(0); });
		await cities.getByText("No cities yet.").waitFor();
		assert.equal(await table.isVisible(), false);

		// Loading and failing come before having none, and what's here already stays.
		assert.equal(await example("Loading").locator("wa-spinner").isVisible(), true);
		assert.equal(await example("Loading").getByText("No cities yet.").count(), 0);
		assert.equal(await example("It failed").locator("data-table").innerText(), "The atlas can't be reached.");
		assert.equal(await example("Read again, over its rows").locator("wa-spinner").isVisible(), true);
		assert.equal(await example("Read again, over its rows").getByRole("cell", { "name": "Vienna" }).isVisible(), true);
	});
});

test("a table that comes later is taken, and one wider than its room scrolls in it, not the page", async function() {
	await withPage("data-table", async function(page, example) {
		const late = example("Its rows came").locator("data-table");

		await late.evaluate(function(shown) {
			const table = shown.querySelector("table");

			table.remove();
			shown.append(table);
		});
		await late.locator("wa-scroller table").waitFor();
		assert.equal(await late.getByRole("cell", { "name": "Vienna" }).isVisible(), true);

		const wide = example("Wider than its room").locator("wa-scroller");

		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
		await wide.evaluate((scroller) => { scroller.shadowRoot.querySelector<HTMLElement>("[part~=content]").focus(); });
		await page.keyboard.press("End");
		await page.waitForFunction(function(scroller) {
			const last = scroller.querySelector("th:last-child").getBoundingClientRect();

			return last.right <= scroller.getBoundingClientRect().right + 1;
		}, await wide.elementHandle());
	});
});

test("its rows are filtered, sorted, picked and paged, and a row that comes later is one of them", async function() {
	await withPage("data-table", async function(page, example) {
		const trips = example("Filtered, sorted, picked and paged").locator("data-table");
		const shown = () => trips.locator("tbody tr:visible").evaluateAll((rows) => rows.map((row) => row.querySelector("td:not([data-pick])").textContent));

		assert.deepEqual(await shown(), ["Lisbon", "Vienna", "Porto"]);

		// 87 is less than 1,242, which text wouldn't say.
		await trips.locator("th", { "hasText": "Cost" }).locator("wa-button").click();
		assert.deepEqual(await shown(), ["Porto", "Lisbon", "Braga"]);
		await trips.locator("th", { "hasText": "Cost" }).locator("wa-button").click();
		assert.deepEqual(await shown(), ["Vienna", "Graz", "Braga"]);

		await trips.getByRole("button", { "name": /next/iu }).click();
		assert.deepEqual(await shown(), ["Lisbon", "Porto"]);

		// Picking every row picks those that match, on every page, and the rest stay as they were.
		await trips.getByRole("searchbox", { "name": "Filter the trips" }).fill("booked");
		assert.deepEqual(await shown(), ["Vienna", "Graz", "Lisbon"]);
		await trips.locator("thead wa-checkbox").click();
		assert.equal(await trips.getByText("3 of 5 rows picked").isVisible(), true);

		await trips.evaluate(function(table) {
			const row = table.querySelector("tbody").insertRow();

			for (const text of ["Faro", "Booked", "2,000"]) {
				row.insertCell().textContent = text;
			}
		});
		await trips.getByText("3 of 6 rows picked").waitFor();
		assert.deepEqual(await shown(), ["Faro", "Vienna", "Graz"]);

		await trips.getByRole("searchbox", { "name": "Filter the trips" }).fill("nowhere");
		await trips.getByText("Nothing matches.").waitFor();

		await trips.getByRole("searchbox", { "name": "Filter the trips" }).fill("");
		await trips.getByText("Columns").click();
		await trips.getByRole("menuitemcheckbox", { "name": "Status" }).click();
		assert.equal(await trips.getByRole("cell", { "name": "Booked" }).first().isVisible(), false);
		await page.keyboard.press("Escape");
	});
});

test("who draws the rows can put them in order instead", async function() {
	await withPage("data-table", async function(_, example) {
		const trips = example("Filtered, sorted, picked and paged").locator("data-table");

		await trips.evaluate((table) => { table.addEventListener("table-sort", (event) => { event.preventDefault(); }); });
		await trips.locator("th", { "hasText": "City" }).locator("wa-button").click();
		assert.equal(await trips.locator("th", { "hasText": "City" }).getAttribute("aria-sort"), "ascending");
		assert.equal(await trips.locator("tbody tr td:not([data-pick])").first().innerText(), "Lisbon");
	});
});
