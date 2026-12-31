/**
 * The preview windows (shell/preview-windows.tsx), as a person has them: `vite` opens one onto its server, its page runs, a
 * save reaches it, another can be opened, and closing them stops the server, as stopping the server closes them. Runs in the
 * editor: Run File.
 */
import { expect, test } from "@playwright/test";

import { devApp, openEditor, openFile, openTerminal, previewBars, previewWindows, READABLE_TERMINAL, retype } from "./editor";

const said = (text) => `document.querySelector("#app")!.textContent = "${text}";`;

test("vite opens a window: its page runs, a save reaches it, another opens, and the last one closing stops the server", async ({ page }) => {
	const workbench = await openEditor(page, devApp("winapp", "first"));

	await openFile(workbench, "winapp/src/main.ts");

	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("cd winapp && vite\n");

	const shown = previewWindows(page);
	const pageOf = (at) => shown.nth(at).frameLocator("iframe").locator("#app");

	await expect(pageOf(0)).toHaveText("first", { "timeout": 90_000 });
	await expect(shown).toHaveAttribute("label", "Preview :5173");
	expect((await shown.locator("iframe").boundingBox()).height).toBeGreaterThan(100);

	// A save reaches the page, without anything else asking.
	await retype(workbench, said("saved"));
	await expect(pageOf(0)).toHaveText("saved", { "timeout": 60_000 });

	// Another window onto the same server, not over the first.
	await previewBars(page).locator("[title='Another window onto this server']").click();
	await expect(pageOf(1)).toHaveText("saved", { "timeout": 60_000 });

	const [one, two] = [await shown.nth(0).boundingBox(), await shown.nth(1).boundingBox()];

	expect([one.x, one.y]).not.toEqual([two.x, two.y]);

	// A save reaches both.
	await retype(workbench, said("both"));
	await expect(pageOf(0)).toHaveText("both", { "timeout": 60_000 });
	await expect(pageOf(1)).toHaveText("both", { "timeout": 60_000 });

	// Closing one keeps the server, and the other; closing the last stops it.
	const close = previewBars(page).last().locator("[title='Close']");

	await close.click();
	await expect(shown).toHaveCount(1);
	await expect(output).not.toContainText("vite: dev server stopped");

	await close.click();
	await expect(shown).toHaveCount(0);
	await expect(output).toContainText("vite: dev server stopped", { "timeout": 30_000 });
});

test("a server stopped elsewhere closes its windows", async ({ page }) => {
	const workbench = await openEditor(page, devApp("winapp2", "here"));
	const first = await openTerminal(workbench);

	await first.input.pressSequentially("cd winapp2 && vite\n");
	await expect(previewWindows(page)).toHaveCount(1, { "timeout": 90_000 });

	const second = await openTerminal(workbench);

	await second.input.pressSequentially("ps\n");

	const row = second.output.locator("div", { "hasText": /running\s+service\s+\d+/u });

	await expect(row).toBeVisible({ "timeout": 15_000 });

	const [run] = (await row.textContent()).trim().split(/\s+/u);

	await second.input.pressSequentially(`kill ${run}\n`);
	await expect(previewWindows(page)).toHaveCount(0, { "timeout": 30_000 });
});

test("a window's Restart starts its server again, in one window", async ({ page }) => {
	const workbench = await openEditor(page, devApp("winapp5", "again"));
	const { input } = await openTerminal(workbench);
	const shown = previewWindows(page);

	await input.pressSequentially("cd winapp5 && vite\n");
	await expect(shown).toHaveCount(1, { "timeout": 90_000 });
	await previewBars(page).first().locator("[title='Another window onto this server']").click();
	await expect(shown).toHaveCount(2);
	await previewBars(page).last().locator("[title='Restart this server']").click();
	await expect(shown).toHaveCount(1, { "timeout": 30_000 });
	await expect(shown.frameLocator("iframe").locator("#app")).toHaveText("again", { "timeout": 60_000 });
});

test("past the room for it, the cascade of windows starts again rather than going off the page", async ({ page }) => {
	const workbench = await openEditor(page, devApp("winapp3", "many"));
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd winapp3 && vite\n");

	const shown = previewWindows(page);
	// (from the one in front: another clicked would come over the rest)
	const another = async (count) => {
		await previewBars(page).last().locator("[title='Another window onto this server']").click();
		await expect(shown).toHaveCount(count);
	};

	await expect(shown).toHaveCount(1, { "timeout": 90_000 });

	// (this editor's page, in its own test window, has the fewest places: four)
	for (const count of [2, 3, 4, 5]) {
		await another(count);
	}

	const [first, second, last] = [await shown.nth(0).boundingBox(), await shown.nth(1).boundingBox(), await shown.nth(4).boundingBox()];

	expect(second.y).toBeGreaterThan(first.y);
	expect(last.y).toBe(first.y);

	for (const left of [4, 3, 2, 1, 0]) {
		await previewBars(page).last().locator("[title='Close']").click();
		await expect(shown).toHaveCount(left);
	}
});

test("a page's script by an absolute path is its server's: what it imports comes, a file beside it", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("winapp3", "unused"),
		"winapp3/src/said.ts": "export const said = \"from beside it\";\n",
		"winapp3/src/main.ts": "import { said } from \"./said\";\n\ndocument.querySelector(\"#app\")!.textContent = said;\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd winapp3 && vite\n");
	await expect(previewWindows(page).frameLocator("iframe").locator("#app")).toHaveText("from beside it", { "timeout": 90_000 });
});

test("a page's worker has the packages it imports by name, as its page has them", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("workapp", "unused"),
		"workapp/package.json": JSON.stringify({
			"name": "workapp",
			"dependencies": { "counted": "file:../counted", "ms": "^2" }
		}),
		"workapp/src/work.ts": "import { count } from \"counted\";\nimport ms from \"ms\";\n\npostMessage([count(), ms(60_000)].join(\" \"));\n",
		"workapp/src/main.ts": [
			"import { count } from \"counted\";",
			"import \"./twice\";",
			"",
			"new Worker(new URL(\"./work.ts\", import.meta.url), { \"type\": \"module\" }).onmessage = ({ data }): void => {",
			"\tdocument.querySelector(\"#app\")!.textContent = [count(), data].join(\", \");",
			"};",
			""
		].join("\n"),
		"workapp/src/twice.ts": "import { count } from \"counted\";\n\ncount();\n",
		"counted/package.json": JSON.stringify({ "name": "counted", "exports": "./index.ts" }),
		"counted/index.ts": "let calls = 0;\n\nexport const count = (): number => calls += 1;\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd workapp && vite\n");
	await expect(previewWindows(page).frameLocator("iframe").locator("#app")).toHaveText("2, 1 1m", { "timeout": 90_000 });
});

test("what a page listens for on the window at the top is heard on its own, as in a tab to itself", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("topapp", "unused"),
		"topapp/src/main.ts": [
			"const app = document.querySelector(\"#app\")!;",
			"let ups = 0;",
			"const up = (): void => {",
			"\tups += 1;",
			"\tapp.textContent = [\"up\", ups].join(\" \");",
			"\twindow.top!.removeEventListener(\"mouseup\", up);",
			"};",
			"",
			"window.top!.addEventListener(\"mouseup\", up);",
			"app.addEventListener(\"click\", () => { app.textContent += \", clicked\"; });",
			"app.textContent = \"ready\";",
			""
		].join("\n")
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd topapp && vite\n");

	const app = previewWindows(page).frameLocator("iframe").locator("#app");

	await expect(app).toHaveText("ready", { "timeout": 90_000 });
	await app.click();
	await expect(app).toHaveText("up 1, clicked");
	await app.click();
	await expect(app).toHaveText("up 1, clicked, clicked");
});

test("a file with a space in its name is served: beside the page, outside its folder, and in a package", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("winapp5", "unused"),
		"winapp5/package.json": JSON.stringify({
			"name": "winapp5",
			"dependencies": { "maps": "file:../maps" }
		}),
		"winapp5/src/two words/count.ts": "let calls = 0;\n\nexport const count = (): number => calls += 1;\n",
		"winapp5/src/two words/first.ts": "import { count } from \"./count\";\n\ncount();\n",
		"winapp5/src/main.ts": [
			"import \"./two words/first\";",
			"import { count } from \"./two words/count.ts\";",
			"import { outside } from \"../../shared files/said it\";",
			"import { map } from \"maps\";",
			"",
			"const beside = await (await fetch(new URL(\"../assets/Plains of snow.json\", import.meta.url))).json();",
			"",
			"document.querySelector(\"#app\")!.textContent = [beside, outside, await map(), count()].join(\", \");",
			""
		].join("\n"),
		"winapp5/assets/Plains of snow.json": "\"beside\"",
		"shared files/said it.ts": "export const outside = \"outside\";\n",
		"maps/package.json": JSON.stringify({ "name": "maps", "exports": "./index.ts" }),
		"maps/index.ts": "export const map = async (): Promise<string> => (await fetch(new URL(\"./Garden of war.json\", import.meta.url))).json();\n",
		"maps/Garden of war.json": "\"packaged\""
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd winapp5 && vite\n");
	await expect(previewWindows(page).frameLocator("iframe").locator("#app")).toHaveText("beside, outside, packaged, 2", { "timeout": 90_000 });
});

test("a page imports a package of the workspace's by its exports, one module however it's reached, and a save to it updates the page", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("winapp4", "unused"),
		"winapp4/package.json": JSON.stringify({
			"name": "winapp4",
			"dependencies": { "parts": "file:../parts" }
		}),
		"winapp4/src/main.ts": "import { counted } from \"parts\";\nimport { count } from \"parts/lib/count\";\n\ncount();\ndocument.querySelector(\"#app\")!.textContent = counted();\n",
		"parts/package.json": JSON.stringify({
			"name": "parts",
			"exports": { ".": "./src/index.ts", "./lib/*": "./src/lib/*.ts" }
		}),
		"parts/src/index.ts": "import { count } from \"./lib/count\";\n\nexport const counted = (): string => \"counted \" + String(count());\n",
		"parts/src/lib/count.ts": "let calls = 0;\n\nexport function count(): number {\n\tcalls += 1;\n\n\treturn calls;\n}\n"
	});
	const { input } = await openTerminal(workbench);
	const app = previewWindows(page).frameLocator("iframe").locator("#app");

	await input.pressSequentially("cd winapp4 && vite\n");
	await expect(app).toHaveText("counted 2", { "timeout": 90_000 });

	const second = await openTerminal(workbench);

	await second.input.pressSequentially("echo 'export const counted = () => \"saved\";' > parts/src/index.ts\n");
	await expect(app).toHaveText("saved", { "timeout": 30_000 });
});

// A program's launched browser is the preview windows (D-28), and its page reaches the program's own server: going to it,
// fetching from it, and asked through page.request (D-29).
test("a launched browser's page reaches the program's own server", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"launch.mjs": [
			"import * as http from \"node:http\";",
			"import { chromium } from \"playwright\";",
			"",
			"const server = http.createServer((request, response) => {",
			"\tresponse.writeHead(200, { \"content-type\": \"text/plain\" });",
			"\tresponse.end(request.url === \"/data\" ? \"from the server\" : \"served\");",
			"});",
			"",
			"await new Promise((resolve) => server.listen(0, \"127.0.0.1\", resolve));",
			"",
			"const origin = \"http://127.0.0.1:\" + String(server.address().port);",
			"const browser = await chromium.launch();",
			"const page = await browser.newPage();",
			"",
			"await page.goto(origin);",
			"console.log([await page.evaluate(() => document.body.textContent), await page.evaluate(async (url) => (await fetch(url)).text(), origin + \"/data\"), await (await page.request.get(origin + \"/data\")).text()].join(\" | \"));",
			"await browser.close();",
			"server.close();",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node launch.mjs\n");
	await expect(output).toContainText("served | from the server | from the server", { "timeout": 120_000 });
});

test("a module that doesn't parse isn't served: the terminal says where it's wrong, and the page has it once it's mended", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("typoapp", ""),
		"typoapp/src/main.ts": "import { add } from \"./add\";\n\ndocument.querySelector(\"#app\")!.textContent = String(add(1, 2));\n",
		"typoapp/src/add.ts": "export function add((a: number, b: number) {\n\treturn a + b;\n}\n"
	});

	await openFile(workbench, "typoapp/src/add.ts");

	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("cd typoapp && vite\n");
	await expect(output).toContainText("[vite] error typoapp/src/add.ts:1:21: Parameter declaration expected.", { "timeout": 90_000 });

	await retype(workbench, "export const add = (a: number, b: number) => a + b;");
	await expect(previewWindows(page).frameLocator("iframe").locator("#app")).toHaveText("3", { "timeout": 60_000 });
});
