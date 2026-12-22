import type { Page } from "playwright";
import type { DiffView } from "../src/diff-view";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { withPage } from "../../collection/serve";

const GRAMMARS = "https://lighter.codehike.org/**";

// The grammars and themes codehike fetches, from its own package.
async function grammars(page: Page) {
	const codehike = createRequire(createRequire(import.meta.url).resolve("codehike/code"));
	const folder = path.dirname(codehike.resolve("@code-hike/lighter"));
	const kinds = { "grammars": "grammar", "themes": "theme" };

	await page.route(GRAMMARS, async function(route) {
		const [, kind, id] = /\/(grammars|themes)\/(.+)\.json$/u.exec(route.request().url());
		const file = path.join(folder, kinds[kind], id + ".mjs");

		if (fs.existsSync(file)) {
			const { "default": found } = await import(url.pathToFileURL(file).href);

			// (a grammar comes with those it embeds)
			await route.fulfill({
				"json": kind === "grammars"
					? [found]
					: found
			});
		} else {
			await route.fulfill({ "status": 404 });
		}
	});
}

test("its lines are picked one by one or a change at a time, what didn't change opens, and a change is discarded from its menu", { "timeout": 40_000 }, async function() {
	await withPage("diff-view", async function(page) {
		const example = page.getByRole("region", { "name": "Two changes" });
		const fired = async (text: string) => example.locator("output").getByText(text, { "exact": true }).waitFor({ "timeout": 5000 });
		const changes = example.getByTitle("whole change");

		await changes.first().waitFor({ "timeout": 15_000 });
		assert.equal(await changes.count(), 2);

		// (its code is colored)
		assert.ok(new Set(await page.locator("diff-view span").evaluateAll((spans) => spans.map((span) => getComputedStyle(span).color))).size > 2);

		// Its code is colored for what it's in, not for the system.
		const keyword = () => page.evaluate(() => getComputedStyle([
			...document.querySelectorAll("diff-view span")
		].find((span) => span.children.length === 0 && span.textContent.startsWith("export"))).color);
		const light = await keyword();

		await page.evaluate(() => { document.documentElement.classList.replace("wa-light", "wa-dark"); });

		while (await keyword() === light) {
			await page.waitForTimeout(50);
		}

		await example.getByTitle("Exclude this line from the commit").first().click();
		await fired("pick [0]");
		await changes.last().click();
		await fired("pick [0,15,16]");
		await changes.last().click();
		await fired("pick [0]");

		const gap = example.getByText("unchanged lines");

		await gap.click();
		assert.equal(await gap.count(), 0);

		await changes.last().click({ "button": "right" });
		await page.getByText("Discard this change (2 lines)").click();
		await fired("discard [15,16]");

		// What it's told is left out, it shows left out, whatever was picked in it.
		await example.locator("diff-view").evaluate((diff: DiffView) => {
			diff.change = {
				...diff.change,
				"leftOut": [0, 15, 16]
			};
		});
		await example.getByTitle("Include this whole change").nth(1).waitFor({ "timeout": 5000 });
	}, grammars);
});

test("with no grammar to color it by, it's shown as text", async function() {
	await withPage("diff-view", async function(page) {
		const diff = page.locator("diff-view").first();

		await diff.getByText("+greet(\"newer\");").waitFor({ "timeout": 15_000 });
		assert.match(await diff.innerText(), /-export function greet\(name\)[\s\S]*\+export function greet\(name: string\)[\s\S]*⋯ 8 unchanged/u);
	}, async function(page) {
		await page.route(GRAMMARS, async (route) => route.abort());
	});
});
