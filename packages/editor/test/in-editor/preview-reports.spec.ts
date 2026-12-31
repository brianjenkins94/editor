/**
 * What an app in a preview window says, as a person reads it (F-140): its console in an Output channel of its window's, an
 * error nothing handled in Problems on the line that threw it, and an app's own log, joined through the window's tap. Runs in
 * the editor: Run File.
 */
import { expect, test } from "@playwright/test";

import { devApp, openEditor, openFile, openTerminal, previewWindows, problems, retype, runCommand } from "./editor";

const fails = `interface Order { "items"?: string[] }

const order: Order = {};

document.querySelector("#app")!.textContent = "loaded";
console.log("the order is", order);

document.querySelector("#app")!.addEventListener("click", () => {
	throw new Error("there are no items");
});

void Promise.reject(new Error("the shop is shut"));
`;

// (an app's hub joins with linkPreviewHost, which shared/preview-app.ts tests: here a message as it sends one)
const joins = `
const port = (window as any).__editorTap.connect();

port.postMessage({ "\\0hub": { "subject": "$sys.log.shop", "data": { "kind": "log", "level": "info", "message": "opened the till", "attrs": {}, "time": Date.now(), "depth": 0 } } });
`;

test("a page that fails as it loads says why on its window, with what its server refused it, and the line opens", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("dark", ""),
		"dark/src/main.ts": "const map = await (await fetch(\"/assets/map one.json\")).json();\n\ndocument.querySelector(\"#app\")!.textContent = map.name;\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd dark && vite\n");

	const notice = previewWindows(page).locator("action-callout");

	await expect(notice).toContainText("is not valid JSON", { "timeout": 90_000 });
	await expect(notice).toContainText("404 /assets/map one.json");
	await notice.getByText("Dismiss").click();
	await expect(notice).toHaveCount(0);

	// Loaded again as it fails another way, it says that, and where, and nothing once it's mended.
	await openFile(workbench, "dark/src/main.ts");
	await retype(workbench, "document.querySelector(\"#app\"!.textContent = \"mended\";\n");
	await expect(notice).toContainText("dark/src/main.ts:1:", { "timeout": 60_000 });
	await openFile(workbench, "dark/index.html");
	await notice.getByText("Open main.ts:1").click();
	await expect(workbench.locator(".tab.active")).toContainText("main.ts", { "timeout": 30_000 });
	await expect(notice).toHaveCount(0);
	await retype(workbench, "document.querySelector(\"#app\")!.textContent = \"mended\";\n");
	await expect(previewWindows(page).frameLocator("iframe").locator("#app")).toHaveText("mended", { "timeout": 60_000 });
	await expect(notice).toHaveCount(0);
});

test("a page whose worker can't start, or throws, says so on its window", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("helped", ""),
		"helped/src/main.ts": "new Worker(new URL(\"./work.ts\", import.meta.url), { \"type\": \"module\" });\n",
		"helped/src/work.ts": "import \"nowhere-to-be-found\";\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd helped && vite\n");

	const notice = previewWindows(page).locator("action-callout");

	await expect(notice).toContainText("Unable to load a worker, /src/work.ts", { "timeout": 90_000 });
	await openFile(workbench, "helped/src/work.ts");
	await retype(workbench, "throw new Error(\"no help\");\n");
	await expect(notice).toContainText("no help", { "timeout": 60_000 });
	await expect(notice).toContainText("Open work.ts:1");
});

test("a page's console is in its window's Output, and its uncaught errors in Problems on the lines that threw them", async ({ page }) => {
	const workbench = await openEditor(page, { ...devApp("shop", ""), "shop/src/main.ts": fails + joins });

	await openFile(workbench, "shop/src/main.ts");

	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd shop && vite\n");

	const app = previewWindows(page).frameLocator("iframe").locator("#app");

	await expect(app).toHaveText("loaded", { "timeout": 90_000 });
	await app.click();

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "there are no items" })).toContainText("[Ln 9, Col 8]", { "timeout": 30_000 });
	await expect(rows.filter({ "hasText": "the shop is shut" })).toContainText("[Ln 12, Col 21]");

	await runCommand(workbench, "Output: Show Output Channels...");

	const pick = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();

	// (the palette's own box, with the command in it, until the command opens its own)
	await expect(pick).toHaveValue("", { "timeout": 15_000 });
	await pick.fill("Preview :5173");
	await expect(workbench.locator(".quick-input-list .monaco-list-row.focused")).toContainText("Preview :5173");
	await pick.press("Enter");

	const output = workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first();

	const filter = workbench.locator(".part.panel .viewpane-filter input").first();

	// (the window is small: each line is filtered for, as log.spec.ts does)
	for (const line of ["the order is {}", "main.ts:9:8", "opened the till"]) {
		await filter.fill(line);
		await expect(output).toContainText(line, { "timeout": 30_000 });
	}

	// A save that mends it takes them away.
	await retype(workbench, "document.querySelector(\"#app\")!.textContent = \"mended\";\n");
	await expect(app).toHaveText("mended", { "timeout": 60_000 });
	await expect((await problems(workbench)).filter({ "hasText": /no items|is shut/u })).toHaveCount(0);
});
