import { isEntry } from "@brianjenkins94/util/env";

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createServer, mergeConfig } = await import("vite");
	const { launchChromium } = await import("@brianjenkins94/util/playwright/chromium");
	const { config } = await import("../../vite");

	const server = await createServer(mergeConfig(config, {
		"server": { "port": 0 }
	}));
	const browser = await launchChromium();

	try {
		await server.listen();

		const page = await browser.newPage();

		await page.goto(server.resolvedUrls.local[0]);

		const workbench = page.frameLocator("iframe").frameLocator("iframe[title=workbench]");
		const callStack = workbench.locator(".debug-call-stack .monaco-list-row");
		const stoppedAt = (frame: RegExp) => callStack.first().filter({ "hasText": frame }).waitFor();
		const local = (variable: RegExp) => workbench.getByRole("treeitem", { "name": variable }).waitFor();
		const press = (button: string) => workbench.getByRole("button", {
			"name": new RegExp("^" + button, "u")
		}).click();

		await workbench.getByRole("button", { "name": "Explorer Section: workspace" }).hover({ "timeout": 60_000 });
		await workbench.getByRole("button", { "name": "New File..." }).click();
		await page.keyboard.type("run.js");
		await page.keyboard.press("Enter");
		await workbench.locator(".monaco-editor .view-lines").click();
		await page.keyboard.press("Control+a");
		await page.keyboard.type("const point = { x: 1, y: [2, 3] };\nconst add = (a, b) => a + b;\nconst sum = add(2, 3);\nconst twice = add(sum, sum);\nconsole.log(\"twice\", twice);\n");
		await page.keyboard.press("Control+s");
		await page.keyboard.press("Control+Home");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("F9");
		await page.keyboard.press("F5");
		await stoppedAt(/^main.*3:1$/u);

		await press("Step Over");
		await stoppedAt(/^main.*4:1$/u);
		await workbench.getByRole("treeitem", { "name": "Local" }).click();
		await local(/^sum, value 5/u);
		await local(/^point, value \{x: 1, y: Array\(2\)\}/u);
		await workbench.getByRole("treeitem", { "name": /^point, value/u }).click();
		await local(/^y, value \(2\) \[2, 3\]/u);

		await press("Step Into");
		await stoppedAt(/^add.*2:23$/u);
		await local(/^a, value 5/u);
		assert.equal(await workbench.getByRole("treeitem", { "name": /^sum, value/u }).count(), 0);
		await workbench.getByRole("treeitem", { "name": "Closure" }).waitFor();

		await press("Step Out");
		await stoppedAt(/^main.*4:15$/u);
		assert.equal(await callStack.count(), 1);

		await press("Continue");
		await workbench.locator(".repl").filter({ "hasText": "twice 10" }).waitFor();
	} finally {
		await browser.close();
		await server.close();
	}
}
