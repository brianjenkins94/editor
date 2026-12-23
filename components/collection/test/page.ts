import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { withPage } from "../serve";

const COMPONENTS = url.fileURLToPath(new URL("../..", import.meta.url));

// (the ones that aren't elements: this, VS Code itself, and the theme's look)
const OTHERS = ["collection", "monaco-vscode-api", "vscode-theme"];

const components = fs.readdirSync(COMPONENTS).filter((name) => fs.existsSync(`${COMPONENTS}/${name}/package.json`) && !OTHERS.includes(name)).sort();

test("every component has examples, for its page, and a test of that page, which npm test runs", function() {
	const missing = components.flatMap(function(name) {
		const { scripts } = JSON.parse(fs.readFileSync(`${COMPONENTS}/${name}/package.json`)) as { "scripts"?: Record<string, string> };

		return [
			...["custom-elements.json", "src/examples.ts", "test/page.ts"].filter((file) => !fs.existsSync(`${COMPONENTS}/${name}/${file}`)),
			...scripts?.["test"]?.includes("test/page.ts") === true
				? []
				: ["a test script that runs test/page.ts"]
		].map((part) => `${name}: ${part}`);
	});

	assert.deepEqual(missing, [], "A component has a page showing each of its states, and a test that uses it (D-70).");
});

test("every component that defines an element is listed, and choosing one shows its page, what it's made from and what it takes", async function() {
	await withPage("", async function(page) {
		// (a machine's patterns are listed in groups after them)
		assert.deepEqual(await page.locator("nav > wa-button").allTextContents(), components);

		for (const name of components) {
			await page.locator("nav").getByText(name, { "exact": true }).click();
			await page.waitForFunction((label) => {
				const frame = document.querySelector("iframe").contentDocument;

				return frame?.title === label && frame.defaultView.customElements.get(label) !== undefined;
			}, name);
			await page.locator("wa-details code", { "hasText": name }).first().waitFor({ "state": "attached" });
		}
	});
});

test("the one the address names is tried narrower, and dark", async function() {
	await withPage("", async function(page) {
		await page.goto(page.url() + "#file-row");
		await page.reload();
		await page.getByRole("table", { "name": "Attributes" }).getByText("The file's path").waitFor();

		const inside = page.frameLocator("iframe");
		const row = inside.getByRole("region", { "name": "Left out" });

		await row.waitFor();

		const frame = page.locator("iframe");
		const wide = await frame.boundingBox();

		// Dragged to within reach of a stop, it takes it, though the pointer crosses the page on the way.
		await page.mouse.move(wide.x + wide.width + 1, wide.y + 100);
		await page.mouse.down();
		await page.mouse.move(wide.x + 500, wide.y + 100, { "steps": 5 });
		await page.mouse.move(wide.x + 385, wide.y + 100, { "steps": 5 });
		await page.mouse.up();
		await page.getByText("380 px", { "exact": true }).waitFor();

		// The page works again once it's let go.
		await row.locator("wa-checkbox").click();
		await row.getByText("pick true").waitFor();

		const isDark = () => frame.evaluate((element: HTMLIFrameElement) => element.contentWindow.matchMedia("(prefers-color-scheme: dark)").matches);
		const was = await isDark();

		await page.getByText("Dark", { "exact": true }).click();
		assert.equal(await isDark(), !was);
	}, async function(page) {
		// (Playwright's default holds every frame to light)
		await page.emulateMedia({ "colorScheme": null });
	});
});
