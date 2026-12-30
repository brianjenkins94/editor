// `playwright test`, as a repository's own scripts have it (terminal/commands/playwright, F-201). Runs in the editor: Run
// File.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL } from "./editor";

// A repository's specs as its own test script runs them: found by its config, against the server the config starts, at its
// baseURL, and the ones -g picks.
test("npx playwright test runs the specs a repository's config names, against the server it starts", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"site/package.json": JSON.stringify({ "name": "site", "type": "module", "scripts": { "test": "playwright test" } }),
		"site/playwright.config.ts": "import { defineConfig, devices } from \"@playwright/test\";\n\nexport default defineConfig({\n\t\"testDir\": \"./e2e\",\n\t\"testIgnore\": /later/u,\n\t\"retries\": 1,\n\t\"expect\": { \"timeout\": 1500 },\n\t\"use\": { \"baseURL\": \"http://localhost:4321\" },\n\t\"projects\": [{ \"name\": \"chromium\", \"use\": { ...devices[\"Desktop Chrome\"] } }, { \"name\": \"safari\", \"use\": { ...devices[\"Desktop Safari\"] } }],\n\t\"webServer\": { \"command\": \"node server.mjs\", \"url\": \"http://localhost:4321\", \"reuseExistingServer\": true }\n});\n",
		"site/server.mjs": "import { createServer } from \"node:http\";\n\ncreateServer((request, response) => {\n\tresponse.end(\"At \" + request.url);\n}).listen(4321);\n",
		"site/e2e/home.spec.ts": "import { expect, test } from \"@playwright/test\";\n\ntest.describe(\"home\", () => {\n\ttest(\"greets\", async ({ page }) => {\n\t\tawait page.goto(\"/\");\n\t\tawait expect(page.locator(\"body\")).toHaveText(\"At /\");\n\t});\n\n\ttest(\"is wrong\", () => {\n\t\texpect(1).toBe(2);\n\t});\n});\n",
		"site/e2e/about.spec.ts": "import { expect, test } from \"@playwright/test\";\n\ntest(\"about greets\", async ({ page }) => {\n\tawait page.goto(\"/about\");\n\tawait expect(page.locator(\"body\")).toHaveText(\"At /about\");\n});\n",
		"site/e2e/two.spec.ts": "import { expect, test } from \"@playwright/test\";\n\ntest(\"two pages\", async ({ page, context }) => {\n\tconst other = await context.newPage();\n\n\tawait page.goto(\"/one\");\n\tawait other.goto(\"/two\");\n\tawait page.evaluate(() => {\n\t\tdocument.title = \"kept\";\n\t\tdocument.addEventListener(\"mouseup\", ({ clientX }) => { document.body.textContent = \"Let go at \" + clientX; });\n\t});\n\tawait page.mouse.move(10, 10);\n\tawait page.mouse.down();\n\tawait page.mouse.move(40, 10);\n\tawait page.mouse.up();\n\tawait expect(page.locator(\"body\")).toHaveText(\"Let go at 40\");\n\tawait expect(other.locator(\"body\")).toHaveText(\"At /two\");\n\tawait page.reload();\n\tawait expect(page.locator(\"body\")).toHaveText(\"At /one\");\n\texpect(await page.title()).not.toBe(\"kept\");\n});\n\ntest(\"wrong with two\", async ({ page, context }) => {\n\tawait page.goto(\"/its-own\");\n\tawait (await context.newPage()).goto(\"/another\");\n\texpect(1).toBe(2);\n});\n",
		"site/e2e/there.spec.ts": `import { devices, expect, test } from "@playwright/test";

test("there", async ({ page, viewport }) => {
	expect(page.url()).toBe("about:blank");
	await page.goto("/start?at=1");
	expect(page.url()).toBe("http://localhost:4321/start?at=1");
	expect([viewport, page.viewportSize(), await page.evaluate(() => [innerWidth, innerHeight])]).toEqual([{ "width": 1280, "height": 720 }, { "width": 1280, "height": 720 }, [1280, 720]]);

	await page.evaluate(() => {
		document.body.append(Object.assign(document.createElement("a"), { "href": "/next", "textContent": "Go" }), Object.assign(document.createElement("input"), { "id": "one", "value": "abc" }), Object.assign(document.createElement("input"), { "id": "two" }));
	});
	await page.locator("#one").press("End");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.type("-");
	await page.keyboard.press("Tab");
	await page.keyboard.type("next");
	expect([await page.locator("#one").inputValue(), await page.locator("#two").inputValue()]).toEqual(["ab-c", "next"]);

	await page.getByRole("link").click();
	expect(page.url()).toBe("http://localhost:4321/next");
	await page.evaluate(() => { setTimeout(() => { history.pushState({}, "", "/later"); }, 200); });
	await expect.poll(() => page.url()).toBe("http://localhost:4321/later");
	await page.setViewportSize({ "width": 500, "height": 400 });
	expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([500, 400]);
});

test.describe("on a phone", () => {
	test.use({ ...devices["iPhone 13"] });
	test("is its size", async ({ page }) => {
		await page.goto("/phone");
		expect(await page.evaluate(() => innerWidth)).toBe(390);
	});
});
`,
		"site/e2e/own.spec.ts": `import { expect, mergeExpects, test as base } from "@playwright/test";

const test = base.extend<{ "shop": string }>({
	"shop": async ({ page }, use) => {
		await page.goto("/shop");
		await use("the shop");
		expect(page.url()).toBe("http://localhost:4321/left");
	}
});

test("given its own", async ({ page, shop }, testInfo) => {
	expect([shop, testInfo.title, testInfo.project.name, testInfo.project.retries]).toEqual(["the shop", "given its own", "chromium", 1]);
	await expect(page).toHaveURL("/shop");
	await expect(page).not.toHaveTitle("Another");
	await expect(page).toMatchAriaSnapshot("- text: At /shop");
	await expect(expect(page.locator("body")).toHaveText("Elsewhere")).rejects.toThrow(/Timeout: +1500ms/u);
	await page.evaluate(() => { setTimeout(() => { history.pushState({}, "", "/left"); }, 200); });
	await page.waitForURL("**/left");
	await mergeExpects(expect)(page.locator("body")).toHaveCSS("display", "block");
});

test("the second time", async ({ page }, { retry }) => {
	await page.goto("/time-" + retry);
	await expect(page.locator("body")).toHaveText("At /time-1");
});

test("softly", async ({ page }) => {
	await page.goto("/soft");
	await expect.soft(page.locator("body")).toHaveText("one", { "timeout": 100 });
	console.log("it went on");
});
`,
		"site/e2e/stuck.spec.ts": "import { test } from \"@playwright/test\";\n\ntest(\"never ends\", async ({ page }) => {\n\tawait page.goto(\"/stuck\");\n\tawait page.waitForTimeout(100_000);\n});\n",
		"site/e2e/later.spec.ts": "throw new Error(\"it's ignored\");\n",
		"site/unit.spec.ts": "throw new Error(\"it's outside testDir\");\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("cd site && npx playwright test --list\n");
	await expect(output).toContainText(/e2e\/about\.spec\.ts\s*\/workspace\/site\/e2e\/home\.spec\.ts\s*\/workspace/u, { "timeout": 60_000 });
	await expect(output).not.toContainText("later.spec.ts");

	await input.pressSequentially("clear; npm test -- -g greets | grep -E 'greets|wrong|pass'\n");
	await expect(output).toContainText(/✔ about greets.*pass 1.*✔ greets.*pass 1/u, { "timeout": 60_000 });
	await expect(output).not.toContainText("is wrong");

	// (one by its name, whose failure is the command's)
	await input.pressSequentially("clear; npx playwright test home > said.txt; echo exited $? >> said.txt; grep -E '✔|✖|exited' said.txt\n");
	await expect(output).toContainText(/✔ greets.*✖ is wrong.*exited 1/u, { "timeout": 60_000 });
	await expect(output).not.toContainText("about greets");

	// (one with a second page, each in a window of its own)
	await input.pressSequentially("clear; npx playwright test two -g pages | grep -E '✔|✖|Error'\n");
	await expect(output).toContainText("✔ two pages", { "timeout": 60_000 });

	// (its page's address, size and keys, as Playwright's; the browser that isn't here is said)
	await input.pressSequentially("clear; npx playwright test there > said.txt 2>&1; grep -E '✔|✖|Error|Not here|safari' said.txt\n");
	await expect(output).toContainText(/safari isn't run.*✔ there.*✔ is its size/u, { "timeout": 60_000 });
	await expect(output).toContainText(/Not here, so a test's page.*hasTouch, isMobile/u);

	// (one stopped before it ends: its page goes with it)
	await input.pressSequentially("clear; timeout 15 npx playwright test stuck > said.txt; echo stopped $?\n");
	await expect(page.locator("app-window").frameLocator("iframe").locator("body")).toHaveText("At /stuck", { "timeout": 30_000 });
	await expect(output).toContainText("stopped 124", { "timeout": 60_000 });
	await expect(page.locator("app-window")).toHaveCount(0, { "timeout": 10_000 });

	// (one that fails with two pages: its own is left open to look at)
	await input.pressSequentially("clear; npx playwright test two -g wrong | grep -E '✔|✖'\n");
	await expect(output).toContainText("✖ wrong with two", { "timeout": 60_000 });
	await expect(page.locator("app-window")).toHaveCount(1, { "timeout": 10_000 });
	await expect(page.locator("app-window").frameLocator("iframe").locator("body")).toHaveText("At /its-own");

	// (fixtures of its own, the config's retries and its time for `expect`)
	await input.pressSequentially("clear; npx playwright test own > said.txt 2>&1; grep -E '✔|✖|↻|went on' said.txt\n");
	await expect(output).toContainText(/✔ given its own.*↻ the second time.*✔ the second time.*↻ softly.*✖ softly/u, { "timeout": 60_000 });
	await expect(output).toContainText("it went on");
});
