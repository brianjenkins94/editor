// A preview's page as an agent uses it (F-97): a window opened onto a server a run serves, the page read, its form filled in and sent, another
// page gone to, and a picture of what the window shows.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/previews-driven.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../../debug-mcp/src/server";
import { connectTestClient } from "../../../debug-mcp/src/testing";
import { startSession } from "../architecture-harness";

let debugMcp;
let mcp;
let session;

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	mcp = await connectTestClient(debugMcp);
	session = await startSession({ "debugMcp": "external", "debugMcpPort": await debugMcp.whenListening });
});

after(async () => {
	await mcp?.client.close();
	await session?.close("previews-driven");
	await debugMcp?.close();
});

// eslint-disable-next-line webawesome/no-html-in-strings, webawesome/no-css-in-strings -- they are the pages a program in the test serves
const SERVER = `import { createServer } from "node:http";

const page = (title, body) => "<!doctype html><title>" + title + "</title><style>body { margin: 0 } .swatch { width: 100px; height: 100px; background: rgb(200, 0, 0) } .dark { color-scheme: dark }</style>" + body;

createServer((request, response) => {
	const { pathname, searchParams } = new URL(request.url, "http://localhost");

	response.writeHead(200, { "content-type": "text/html" });
	response.end(pathname === "/dark" ? page("Dark", "<script>document.documentElement.className = 'dark'</script><h1>Dark</h1>") : pathname === "/greet"
		? page("Greeting", "<div class=swatch></div><h1>Hello, " + searchParams.get("who") + ", in " + searchParams.get("tone") + "</h1><button>One</button><button>Two</button>")
		: page("Home", "<form action=/greet><label>Who <input name=who></label><select name=tone aria-label=Tone><option value=low>Low</option><option value=high>High</option></select><button>Greet</button></form>"));
}).listen(4331, () => console.log("listening"));
`;

// (a picture's color at a place, as the page reads it)
async function colorAt(data: string, x: number, y: number): Promise<number[]> {
	return session.page.evaluate(async function([encoded, left, top]) {
		const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${encoded}`)).blob());
		const context = new OffscreenCanvas(image.width, image.height).getContext("2d");

		context.drawImage(image, 0, 0);

		return [
			...context.getImageData(left, top, 1, 1).data
		];
	}, [data, x, y] as const);
}

test("an agent opens a server's page, reads it, fills in its form and sends it, goes elsewhere, and sees what the window shows", async () => {
	await until("the editor's tools", async () => ((await mcp.client.listTools()).tools.some(({ name }) => name === "previews_act")
		? true
		: undefined), { "timeoutMs": 60_000 });
	await session.request("files.write", { "path": "serve.mjs", "content": SERVER }, 30_000);

	const nobody = await mcp.call("previews_open", { "port": 4331 });

	assert.equal(nobody.isError, true);
	assert.match(String(nobody.value), /No run serves :4331/u);

	await session.terminal("node serve.mjs", { "fresh": true });
	await session.eventually("the server", async () => ((await session.request("runs.list")).some((run) => run.port === 4331)
		? true
		: undefined), 60_000);

	assert.deepEqual((await mcp.call("previews_open", { "port": 4331 })).value, { "address": "localhost:4331/", "title": "Home" });

	// What it reads there is what it acts on.
	assert.equal((await mcp.call("previews_read")).value, [
		"localhost:4331/ (Home)",
		"",
		"- text: Who",
		"- textbox \"Who\"",
		"- combobox \"Tone\":",
		"  - option \"Low\" [selected]",
		"  - option \"High\"",
		"- button \"Greet\""
	].join("\n"));

	assert.equal((await mcp.call("previews_act", { "action": "fill", "label": "Who", "value": "Ada" })).isError, undefined);
	await mcp.call("previews_act", { "action": "select", "role": "combobox", "name": "Tone", "value": "high" });
	await mcp.call("previews_act", { "action": "click", "role": "button", "name": "Greet" });
	// (waited for, as the page it went to loads)
	assert.equal((await mcp.call("previews_act", { "action": "hover", "text": "Hello, Ada, in high" })).isError, undefined);

	// One of several has to be said.
	const either = await mcp.call("previews_act", { "action": "click", "role": "button" });

	assert.equal(either.isError, true);
	assert.match(String(either.value), /2 elements/u);

	const { content } = await mcp.client.callTool({ "name": "previews_screenshot", "arguments": {} });
	const picture = content.find(({ type }) => type === "image");

	assert.equal(JSON.parse(content[0].text).title, "Greeting");
	assert.equal(picture.mimeType, "image/png");
	assert.deepEqual(await colorAt(picture.data, 50, 50), [200, 0, 0, 255]);
	assert.deepEqual(await colorAt(picture.data, 300, 50), [255, 255, 255, 255]);

	assert.deepEqual((await mcp.call("previews_goto", { "address": "/greet?who=Bo&tone=low" })).value, { "address": "localhost:4331/greet?who=Bo&tone=low", "title": "Greeting" });
	// A page that sets no background is seen on the browser's own.
	await mcp.call("previews_goto", { "address": "/dark" });

	const dark = (await mcp.client.callTool({ "name": "previews_screenshot", "arguments": {} })).content.find(({ type }) => type === "image");

	assert.deepEqual(await colorAt(dark.data, 300, 200), [18, 18, 18, 255]);

	assert.deepEqual((await mcp.call("previews_goto", { "address": "localhost:4331/", "port": 4331 })).value, { "address": "localhost:4331/", "title": "Home" });
});
