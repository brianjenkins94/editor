import type { Locator, Page } from "playwright";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { withPage } from "../../collection/serve";

const windowOf = (page: Page, title: string) => page.locator(`app-window[label='${title}']`);
const frameOf = (page: Page, title: string) => page.getByRole("dialog", { "name": title });
const place = async (frame: Locator) => Object.values(await frame.boundingBox()).map(Math.round);

async function drag(page: Page, [fromX, fromY]: number[], [toX, toY]: number[]) {
	await page.mouse.move(fromX, fromY);
	await page.mouse.down();
	// (a drag is measured from its first move)
	await page.mouse.move(fromX, fromY);
	await page.mouse.move(toX, toY, { "steps": 8 });
	await page.mouse.up();
}

test("a window is dragged by its bar, sized by its edge, collapses to its bar, and is as it was left when its page is opened again", async function() {
	await withPage("app-window", async function(page) {
		const shown = windowOf(page, "Preview");
		const frame = frameOf(page, "Preview");
		const [x, y, width, height] = await place(frame);

		assert.deepEqual([x, y, width], [24, 200, 420]);
		assert.equal((await shown.boundingBox()).height, 160);

		await drag(page, [x + 200, y + 15], [x + 300, y + 75]);
		assert.deepEqual(await place(frame), [x + 100, y + 60, width, height]);

		await drag(page, [x + 100 + width - 1, y + 60 + height - 1], [x + 160 + width - 1, y + 100 + height - 1]);

		const sized = await place(frame);

		assert.deepEqual(sized.slice(2), [width + 60, height + 40]);

		await frame.locator("icon-button[label=Collapse]").click();
		await shown.and(page.locator("[collapsed]")).waitFor({ "state": "attached" });

		const bar = await place(frame);

		assert.deepEqual(bar.slice(0, 3), sized.slice(0, 3));
		assert.ok(bar[3] < 40);

		await page.reload();
		await shown.and(page.locator("[collapsed]")).waitFor({ "state": "attached" });
		await frame.locator("icon-button[label=Expand]").click();
		await shown.and(page.locator(":not([collapsed])")).waitFor();
		assert.deepEqual(await place(frame), sized);
		assert.equal(await shown.getByText("Its body.").count(), 1);

		// On a smaller page, all of its bar is still there to reach.
		await page.setViewportSize({ "width": 500, "height": 200 });
		await page.reload();
		await shown.waitFor();

		const [left, top, wide] = await place(frame);

		assert.ok(left >= 0 && left + wide <= 500);
		assert.ok(top >= 0 && top + bar[3] <= 200);
	});
});

test("a tab dragged onto another window groups them, the one behind isn't seen, and dragged off it's a window again, its page never loaded twice", async function() {
	await withPage("app-window", async function(page) {
		const [preview, console] = [
			windowOf(page, "Preview"),
			windowOf(page, "Console")
		];
		const tab = (title: string) => page.getByRole("tab", { "name": title });
		const middle = async (at: Locator) => {
			const { x, y, width, height } = await at.boundingBox();

			return [x + width / 2, y + height / 2];
		};

		await preview.evaluate(async function(element) {
			const frame = document.createElement("iframe");
			const { promise, resolve } = Promise.withResolvers<void>();

			frame.addEventListener("load", function() {
				frame.dataset["loads"] = String(Number(frame.dataset["loads"] ?? 0) + 1);
				resolve();
			});
			frame.srcdoc = "A page";
			element.append(frame);
			await promise;
		});

		await frameOf(page, "Console").locator("icon-button[label=Expand]").click();
		await drag(page, await middle(tab("Preview")), await middle(tab("Console")));
		await page.getByRole("dialog").nth(1).waitFor({ "state": "detached" });
		assert.equal(await page.getByRole("tab").count(), 2);
		assert.deepEqual([await preview.isVisible(), await console.isVisible()], [true, false]);
		assert.equal(await console.evaluate((element) => (element as HTMLElementTagNameMap["app-window"]).bodyShown), false);

		await tab("Console").click();
		await console.waitFor();
		assert.deepEqual([await preview.isVisible(), await console.isVisible()], [false, true]);

		await drag(page, await middle(tab("Preview")), [700, 120]);
		await page.getByRole("dialog").nth(1).waitFor();

		const [left, top] = await place(frameOf(page, "Preview"));

		assert.deepEqual([left, top], [670, 105]);
		assert.deepEqual([await preview.isVisible(), await console.isVisible()], [true, true]);
		assert.equal(await preview.locator("iframe").getAttribute("data-loads"), "1");
	});
});

test("its Close, or Delete on its tab, asks its page to close it, and one that can't be closed isn't", async function() {
	await withPage("app-window", async function(page) {
		await page.getByRole("tab", { "name": "Console" }).press("Delete");
		assert.equal(await windowOf(page, "Console").count(), 1);
		await page.getByRole("tab", { "name": "Preview" }).press("Delete");
		assert.equal(await windowOf(page, "Preview").count(), 0);
		await page.reload();
		await frameOf(page, "Preview").locator("icon-button[label=Close]").click();
		assert.equal(await windowOf(page, "Preview").count(), 0);
		assert.equal(await page.getByRole("dialog").count(), 1);
	});
});

test("closing the window in front leaves the one under it in front", async function() {
	await withPage("app-window", async function(page) {
		await windowOf(page, "Console").waitFor({ "state": "attached" });
		await page.evaluate(function() {
			for (const label of ["One", "Two", "Three"]) {
				const added = document.createElement("app-window");

				added.label = label;
				added.toggleAttribute("closable", true);
				added.addEventListener("app-close", () => { added.remove(); });
				document.body.append(added);
			}
		});

		for (const title of ["Three", "Two", "One"]) {
			await frameOf(page, title).locator("icon-button[label=Close]").click();
			await windowOf(page, title).waitFor({ "state": "detached" });
		}
	});
});
