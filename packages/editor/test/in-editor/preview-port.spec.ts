import { expect, test } from "@playwright/test";

import { openEditor, openFile, openTerminal, previewWindows, READABLE_TERMINAL, retype, runCommand } from "./editor";

test("a window opens onto a port a run serves, its address bar goes to another of its pages, and it does again once the editor has reloaded", async ({ page }) => {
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

	// (the whole of it, in its frame: its runs go with it, and so do their windows)
	await page.evaluate(() => {
		document.querySelector<HTMLIFrameElement>("iframe[title=editor]").contentWindow.location.reload();
	});
	await expect(shown).toHaveCount(0, { "timeout": 60_000 });

	const again = await openTerminal(workbench);

	await again.input.pressSequentially("node serve.mjs\n");
	await expect(again.output).toContainText("listening", { "timeout": 60_000 });
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4321" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");
	await expect(shown.frameLocator("iframe").locator("body")).toHaveText("the home page", { "timeout": 30_000 });
});

// (its page is at the server's address in the editor's site, whose service worker answers it, F-98)
test("a server's page signs in and out: the cookies it sets go back with the page's requests, and the page has them", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"serve.mjs": [
			"import { createServer } from \"node:http\";",
			"",
			"createServer((request, response) => {",
			"\tif (request.url === \"/sign-in\") {",
			"\t\tresponse.writeHead(302, { \"location\": \"/\", \"set-cookie\": [\"sid=ada; Path=/; HttpOnly\", \"theme=dark; Path=/; Max-Age=60\"] }).end();",
			"\t} else if (request.url === \"/sign-out\") {",
			"\t\tresponse.writeHead(302, { \"location\": \"/\", \"set-cookie\": \"sid=; Path=/; Max-Age=0\" }).end();",
			"\t} else {",
			"\t\tresponse.writeHead(200, { \"content-type\": \"text/html\" });",
			// eslint-disable-next-line webawesome/no-html-in-strings -- it's the page of the program the test runs
			"\t\tresponse.end(\"<p id=sent>\" + (request.headers.cookie ?? \"nobody\") + `</p><p id=has></p><form method=post action=/sign-in><button>In</button></form><form method=post action=/sign-out><button>Out</button></form><script>document.cookie = \"seen=1; path=/\"; has.textContent = document.cookie;</script>`);",
			"\t}",
			"}).listen(4321, () => console.log(\"listening\"));",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node serve.mjs\n");
	await expect(output).toContainText("listening", { "timeout": 60_000 });
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4321" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");

	const shown = previewWindows(page).frameLocator("iframe");

	await expect(shown.locator("#sent")).toHaveText("nobody", { "timeout": 30_000 });
	await expect(shown.locator("#has")).toHaveText("seen=1");

	await shown.locator("button", { "hasText": "In" }).click();
	await expect(shown.locator("#sent")).toHaveText(/^(?=.*sid=ada)(?=.*theme=dark)(?=.*seen=1)/u, { "timeout": 15_000 });
	// (sid is HttpOnly)
	await expect(shown.locator("#has")).toHaveText(/^(?!.*sid)(?=.*theme=dark)(?=.*seen=1)/u);

	await shown.locator("button", { "hasText": "Out" }).click();
	await expect(shown.locator("#sent")).not.toContainText("sid", { "timeout": 15_000 });
	await expect(shown.locator("#sent")).toContainText("theme=dark");

	// (and none of it is the editor's)
	expect(await page.evaluate(() => document.cookie)).not.toContain("theme=dark");
});

test("a package's dev script opens a window onto what it serves, a file outside its folder too, and it closes as the run ends", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"site/package.json": JSON.stringify({
			"name": "site",
			"type": "module",
			"scripts": { "dev": "node serve.mjs" }
		}),
		"site/serve.mjs": [
			"import { readFileSync } from \"node:fs\";",
			"import { createServer } from \"node:http\";",
			"",
			// (busy for longer than anything waits for an answer, as Vite is while it loads: it's reached all the same)
			"Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 11_000);",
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

test("a server hears of an edit, and tells its page over a socket, which hears the server go", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"said.txt": "as it was",
		"serve.mjs": [
			"import { createHash } from \"node:crypto\";",
			"import { readFileSync, watch } from \"node:fs\";",
			"import { createServer } from \"node:http\";",
			"",
			"const server = createServer((request, response) => {",
			"\tresponse.writeHead(200, { \"content-type\": \"text/html\" });",
			// eslint-disable-next-line webawesome/no-html-in-strings -- it's the page a program in the test serves
			"\tresponse.end(\"<body><script>const socket = new WebSocket(new URL('/feed', location.href)); socket.onmessage = (event) => { document.body.textContent = event.data; }; socket.onclose = () => { document.body.textContent = 'the server went'; };</script></body>\");",
			"});",
			"",
			"server.on(\"upgrade\", (request, socket) => {",
			"\tconst accept = createHash(\"sha1\").update(request.headers[\"sec-websocket-key\"] + \"258EAFA5-E914-47DA-95CA-C5AB0DC85B11\").digest(\"base64\");",
			"\tconst say = () => {",
			"\t\tconst said = Buffer.from(request.url + \" \" + readFileSync(\"said.txt\", \"utf8\"));",
			"",
			"\t\tsocket.write(Buffer.concat([Buffer.from([0x81, said.length]), said]));",
			"\t};",
			"",
			"\tsocket.write(\"HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: \" + accept + \"\\r\\n\\r\\n\");",
			"\tsay();",
			"\twatch(\"said.txt\", say);",
			"});",
			"server.listen(4323, () => console.log(\"listening\"));",
			""
		].join("\n"),
		"package.json": JSON.stringify({ "name": "feed", "type": "module" })
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node serve.mjs\n");
	await expect(output).toContainText("listening", { "timeout": 60_000 });
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4323" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");

	const served = previewWindows(page).frameLocator("iframe").locator("body");

	await expect(served).toHaveText("/feed as it was", { "timeout": 30_000 });

	await openFile(workbench, "said.txt");
	await retype(workbench, "as it is now");
	await expect(served).toHaveText("/feed as it is now", { "timeout": 15_000 });

	await input.press("Control+c");
	await expect(served).toHaveText("the server went", { "timeout": 30_000 });
});

// (a browser tells a request only the origin of a page whose address is this long)
test("a server's page at a long address gets its own files by their plain paths, and so do its workers", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"serve.mjs": [
			"import { createServer } from \"node:http\";",
			"",
			"const served = {",
			// eslint-disable-next-line webawesome/no-html-in-strings -- it's the page of the program the test runs
			"\t\"/\": \"<body><script type=module src=/page.mjs></script></body>\",",
			"\t\"/page.mjs\": \"import { said } from '/said.mjs'; new Worker('/worker.mjs', { type: 'module' }).onmessage = ({ data }) => { document.body.textContent = said + ' ' + data; };\",",
			"\t\"/said.mjs\": \"export const said = 'its own';\",",
			"\t\"/worker.mjs\": \"import { said } from '/said.mjs'; postMessage(said + ' ' + await (await fetch('/api')).text());\",",
			"\t\"/api\": \"answer\"",
			"};",
			"",
			"createServer((request, response) => {",
			"\tconst { pathname } = new URL(request.url, \"http://localhost\");",
			"",
			"\tresponse.writeHead(200, { \"content-type\": pathname === \"/\" ? \"text/html\" : pathname.endsWith(\".mjs\") ? \"text/javascript\" : \"text/plain\" });",
			"\tresponse.end(served[pathname]);",
			"}).listen(4322, () => console.log(\"listening\"));",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node serve.mjs\n");
	await expect(output).toContainText("listening", { "timeout": 60_000 });
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4322" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");

	const shown = previewWindows(page);
	const body = shown.frameLocator("iframe").locator("body");
	const address = shown.locator("wa-input[aria-label='Address'] input");

	await expect(body).toHaveText("its own its own answer", { "timeout": 30_000 });

	await address.fill(`/?${"long".repeat(1500)}`);
	await address.press("Enter");
	await expect(address).toHaveValue(/long/u);
	await expect(body).toHaveText("its own its own answer", { "timeout": 30_000 });
});
