import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, previewWindows, READABLE_TERMINAL, runCommand } from "./editor.mjs";

test("a window opens onto a port a run serves, and its address bar goes to another of its pages", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"serve.mjs": [
			"import { createServer } from \"node:http\";",
			"",
			"createServer((request, response) => {",
			"\tresponse.writeHead(200, { \"content-type\": \"text/plain\" });",
			"\tresponse.end(request.url === \"/about\" ? \"the about page\" : \"the home page\");",
			"}).listen(4321, () => console.log(\"listening\"));",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node serve.mjs\n");
	await expect(output).toContainText("listening", { "timeout": 60_000 });

	// (the port the run serves, listed first)
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4321" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");

	const shown = previewWindows(page);
	const address = shown.locator("wa-input[aria-label='Address'] input");

	await expect(shown).toHaveAttribute("label", "Preview :4321", { "timeout": 30_000 });
	await expect(shown.frameLocator("iframe").locator("body")).toHaveText("the home page", { "timeout": 30_000 });
	await expect(address).toHaveValue("localhost:4321/");

	await address.fill("/about");
	await address.press("Enter");
	await expect(shown.frameLocator("iframe").locator("body")).toHaveText("the about page", { "timeout": 30_000 });
	await expect(address).toHaveValue("localhost:4321/about");
});

test("a package's dev script opens a window onto what it serves, a file outside its folder too, and it closes as the run ends", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"site/package.json": JSON.stringify({ "name": "site", "type": "module", "scripts": { "dev": "node serve.mjs" } }),
		"site/serve.mjs": [
			"import { readFileSync } from \"node:fs\";",
			"import { createServer } from \"node:http\";",
			"",
			"createServer((request, response) => {",
			"\tconst path = new URL(request.url, \"http://localhost\").pathname;",
			"\tconst outside = path.startsWith(\"/@fs/\");",
			"",
			"\tresponse.writeHead(200, { \"content-type\": outside ? \"text/javascript\" : \"text/html\" });",
			// eslint-disable-next-line webawesome/no-html-in-strings -- it's the page a program in the test serves
			"\tresponse.end(outside ? readFileSync(path.slice(4), \"utf8\") : \"<body><script type=module src=/@fs/workspace/shared/said.js></script></body>\");",
			"}).listen(4322, () => console.log(\"listening\"));",
			""
		].join("\n"),
		"shared/said.js": "document.body.textContent = \"from outside its folder\";"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd site && npm run dev\n");

	const shown = previewWindows(page);

	await expect(shown).toHaveAttribute("label", "Preview :4322", { "timeout": 60_000 });
	await expect(shown.frameLocator("iframe").locator("body")).toHaveText("from outside its folder", { "timeout": 30_000 });

	await input.press("Control+c");
	await expect(shown).toHaveCount(0, { "timeout": 30_000 });
});
