import type { Locator, Page } from "playwright";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hear, withPage } from "../../collection/serve";
import { moved } from "../src/moved";

// Each block as it's read, set in by how many hold it.
const read = (example: Locator) => example.locator("[data-block]").evaluateAll((all) => all.map(function(element) {
	let within = element.parentElement.closest("[data-block]");
	let says = element.getAttribute("aria-label");

	while (within !== null) {
		says = "  " + says;
		within = within.parentElement.closest("[data-block]");
	}

	return says;
}));

async function drag(page: Page, from: Locator, to: Locator, below = 1): Promise<void> {
	await from.scrollIntoViewIfNeeded();

	const [start, end] = [await from.boundingBox(), await to.boundingBox()];

	await page.mouse.move(start.x + 12, start.y + 12);
	await page.mouse.down();
	await page.mouse.move(start.x + 20, start.y + 20);
	await page.mouse.move(end.x + 30, end.y + end.height * below, { "steps": 5 });
}

const block = (example: Locator, says: string) => example.locator(`[data-block][aria-label="${says}"]`);
const head = (example: Locator, says: string) => block(example, says).locator("> [data-head]");
const TEA = [
	"Making tea",
	"  Fill the kettle",
	"  If the kettle has boiled",
	"    Wait 3 minutes",
	"    Add the milk",
	"  Drink it"
];

test("a block is dragged from the library into one that holds others, moved with all it holds, and taken out", async function() {
	await withPage("block-stack", async function(page, example) {
		const tea = example("Blocks to put together");
		const entry = tea.locator("[data-entry]", { "hasText": "Pour the water" });

		assert.deepEqual(await read(tea), TEA);

		await drag(page, entry, head(tea, "Wait 3 minutes"));
		assert.equal(await tea.locator("[data-place]").count(), 1, "where it'd go is marked");
		await page.mouse.up();
		assert.deepEqual(await read(tea), [...TEA.slice(0, 4), "    Pour the water", ...TEA.slice(4)]);
		assert.equal(await tea.locator("[data-place], [data-ghost]").count(), 0);

		// With what's in it, and never into itself.
		await drag(page, head(tea, "If the kettle has boiled"), head(tea, "Fill the kettle"), 0);
		await page.mouse.up();
		assert.deepEqual(await read(tea), [
			"Making tea",
			"  If the kettle has boiled",
			"    Wait 3 minutes",
			"    Pour the water",
			"    Add the milk",
			"  Fill the kettle",
			"  Drink it"
		]);

		// Let go with Escape, it stays where it was.
		await drag(page, head(tea, "Drink it"), head(tea, "Fill the kettle"), 0);
		await page.keyboard.press("Escape");
		await page.mouse.up();
		assert.equal((await read(tea)).at(-1), "  Drink it");

		// Back to the library, it's gone.
		await drag(page, head(tea, "Drink it"), entry);
		await page.mouse.up();
		assert.equal((await read(tea)).includes("  Drink it"), false);

		const none = example("One that holds nothing yet");

		await drag(page, none.locator("[data-entry]", { "hasText": "Say" }), head(none, "Making tea"));
		await page.mouse.up();
		assert.deepEqual(await read(none), ["Making tea", "  Say"]);
	});
});

test("without dragging, a place's menu puts one in, and the keyboard moves one, takes one out and fills a blank", async function() {
	await withPage("block-stack", async function(page, example) {
		const tea = example("Blocks to put together");

		// Too narrow for the library beside it, each place still has it.
		await page.setViewportSize({ "width": 400, "height": 800 });
		assert.equal(await tea.locator("[data-entry]").first().isVisible(), false);
		await tea.getByRole("button", { "name": "Add at the end of If the kettle has boiled" }).click();
		await tea.getByRole("menuitem", { "name": "Say" }).click();
		assert.deepEqual(await read(tea), [...TEA.slice(0, 5), "    Say", ...TEA.slice(5)]);

		await block(tea, "Say").focus();
		await page.keyboard.press("Alt+ArrowDown");
		assert.deepEqual(await read(tea), [...TEA.slice(0, 5), "  Say", ...TEA.slice(5)]);
		assert.equal(await block(tea, "Say").evaluate((element) => element === document.activeElement), true, "it can be moved again");
		await page.keyboard.press("Alt+ArrowUp");
		await page.keyboard.press("Alt+ArrowUp");
		assert.deepEqual(await read(tea), [...TEA.slice(0, 4), "    Say", ...TEA.slice(4)]);
		await page.keyboard.press("Delete");
		assert.deepEqual(await read(tea), TEA);

		const filled = await hear(tea.locator("block-stack"), "block-fill");

		await tea.getByRole("button", { "name": "kettle", "exact": true }).click();
		await tea.getByRole("menuitem", { "name": "pan" }).click();
		await tea.getByRole("button", { "name": "3", "exact": true }).click();
		await page.keyboard.type("5");
		await page.keyboard.press("Enter");
		assert.deepEqual(await filled(), [
			{ "block": "boiled", "blank": 1, "choice": 1 },
			{ "block": "steep", "blank": 1, "text": "5" }
		]);
	});
});

test("what's dropped shows where it was put until it's done, and one refused goes back and says why", async function() {
	await withPage("block-stack", async function(page, example) {
		const doing = example("What's dropped is being done");
		const refused = example("What's dropped is refused");
		const swapped = [
			"Making tea",
			"  Drink it",
			"  Fill the kettle",
			...TEA.slice(2, 5)
		];

		await drag(page, head(doing, "Drink it"), head(doing, "Fill the kettle"), 0);
		await page.mouse.up();
		assert.deepEqual(await read(doing), swapped);
		assert.equal(await block(doing, "Drink it").getAttribute("aria-busy"), "true");

		await drag(page, head(refused, "Drink it"), head(refused, "Fill the kettle"), 0);
		await page.mouse.up();
		assert.deepEqual(await read(refused), TEA);
		assert.equal(await block(refused, "Drink it").getByRole("alert").textContent(), "The kettle's in use.");

		// (what's new has no block of its own to go back to)
		await refused.getByRole("button", { "name": "Add at the end of Making tea" }).click();
		await refused.getByRole("menuitem").first().click();
		assert.deepEqual(await read(refused), TEA);
		assert.equal(await block(refused, "Making tea").getByRole("alert").textContent(), "The kettle's in use.");

		const locked = example("Locked");

		await drag(page, head(locked, "Drink it"), head(locked, "Fill the kettle"), 0);
		await page.mouse.up();
		assert.deepEqual(await read(locked), TEA);
		assert.equal(await locked.getByRole("button", { "name": /^(?:Add|Take out)/u }).count(), 0);
	});
});

test("given the same blocks again, an open menu stays open", async function() {
	await withPage("block-stack", async function(_, example) {
		const tea = example("What's dropped is refused");

		await tea.getByRole("button", { "name": "Add at the end of Making tea" }).click();
		await tea.getByRole("menuitem").first().waitFor();
		await tea.locator("block-stack").evaluate((stack: HTMLElement & { "blocks": unknown }) => { stack.blocks = structuredClone(stack.blocks); });
		await tea.getByRole("menuitem").first().click({ "timeout": 2000 });
		assert.equal(await tea.getByRole("alert").textContent(), "The kettle's in use.");
	});
});

test("each block is level with its rows, whatever height they are, and one moved takes its rows with it", async function() {
	await withPage("block-stack", async function(_, example) {
		const beside = example("Level with lines beside it");
		const { y } = await beside.locator("block-stack").boundingBox();
		const top = async (says: string) => Math.round((await block(beside, says).boundingBox()).y - y);

		assert.deepEqual(await Promise.all(["Making tea", "Fill the kettle", "If the kettle has boiled", "Wait 3 minutes", "Add the milk"].map(top)), [0, 32, 128, 160, 192]);
		assert.equal(Math.round((await block(beside, "Making tea").boundingBox()).height), 288);
	});

	const rows = moved([
		{ "id": "all", "sentence": [], "from": 0, "to": 7, "blocks": [
			{ "id": "one", "sentence": [], "from": 1, "to": 1 },
			{ "id": "many", "sentence": [], "from": 3, "to": 6, "blocks": [
				{ "id": "in", "sentence": [], "from": 4, "to": 4 }
			] }
		] }
	], { "block": "many", "into": "all", "index": 0 });

	assert.deepEqual(rows[0].blocks.map(({ blocks, from, id, to }) => [id, from, to, blocks?.[0].from]), [["many", 1, 4, 2], ["one", 5, 5, undefined]]);
	assert.equal(rows[0].to, 7);
});
