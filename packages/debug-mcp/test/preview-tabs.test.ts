// An app running in an editor preview is a tab of its own (its own page tools) that rides its editor tab's link: its
// hubs join the editor's tree (observability's linkPreviewHost), so everything it sends arrives over the editor's
// socket. Stand-ins for both, over one real WebSocket.
import type { Hub } from "@brianjenkins94/hub";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { TestClient } from "../src/testing";
import * as assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHub, pipe, websocketTransport } from "@brianjenkins94/hub";

import { until } from "@brianjenkins94/util/until";
import { servePageToolSet } from "../../observability/src/page-tools";
import { TAB_DISCOVER, TAB_HERE } from "../../observability/src/tabs";
import { createDebugMcp } from "../src/server";
import { connectTestClient } from "../src/testing";

let debugMcp: ReturnType<typeof createDebugMcp>;
let client: Client;
let call: TestClient["call"];
let socket: WebSocket;
let app: Hub;

// Answer tab discovery as `tab` (a preview's app says so).
function answersAs(hub: Hub, tab: string, preview: boolean): void {
	hub.subscribe(TAB_DISCOVER, (data) => {
		hub.publish(TAB_HERE, {
			"query": (data as { "query": string }).query,
			"tab": tab,
			"url": preview ? "http://localhost:5173/__virtual__/ed/5173/" : "http://localhost:5173/",
			"title": tab,
			"visible": true,
			"focused": false,
			...preview
				? { "preview": true, "scope": "preview:5173" }
				: {}
		});
	});
}

before(async () => {
	debugMcp = createDebugMcp({ "port": 0 });

	const port = await debugMcp.whenListening;

	({ client, call } = await connectTestClient(debugMcp));

	// The editor tab: its root hub on the socket, serving a tool of its own.
	const root = createHub({ "id": "root" });

	answersAs(root, "ed", false);
	servePageToolSet(root, "ed", [
		{
			"name": "editor_thing",
			"description": "The editor's.",
			"inputSchema": { "type": "object" },
			"handler": () => "editor"
		}
	]);
	socket = new WebSocket("ws://localhost:" + port);
	await new Promise((resolve) => { socket.addEventListener("open", resolve, { "once": true }); });
	await root.link(websocketTransport(socket)).ready;

	// The app in its preview: its page hub linked into the editor's tree, serving its own tools.
	const [up, down] = pipe();

	app = createHub({ "id": "page" });
	root.link(up);
	await app.link(down).ready;
	answersAs(app, "app1", true);
	servePageToolSet(app, "app1", [
		{
			"name": "app_status",
			"description": "The app's.",
			"inputSchema": { "type": "object" },
			"handler": () => "app"
		}
	]);
});

after(async () => {
	socket?.close();
	await client?.close();
	await debugMcp?.close();
});

test("the app is a tab of its own (marked a preview), riding its editor tab's link", async () => {
	const tabs = await until("both tabs", async () => {
		const { value } = await call("tabs_list");

		return Array.isArray(value) && value.length === 2
			? value as { "tab": string; "preview"?: boolean }[]
			: undefined;
	});

	assert.deepEqual(tabs.map((tab) => [tab.tab, tab.preview === true]).sort(([left], [right]) => String(left).localeCompare(String(right))), [
		["app1", true],
		["ed", false]
	]);
	assert.equal(debugMcp.linkCount(), 1, "one socket");
	assert.equal(debugMcp.linkOf("app1"), debugMcp.linkOf("ed"));
	assert.equal(debugMcp.tabOf(debugMcp.linkOf("ed")), "ed", "the link keeps its editor tab's name");
});

test("a tool only the app serves needs no tab; the editor tab stays the default for the rest", async () => {
	await until("the app's tool", async () => ((await client.listTools()).tools.some((tool) => tool.name === "app_status")
		? true
		: undefined));
	assert.deepEqual(await call("app_status"), { "isError": undefined, "value": "app" });
	assert.deepEqual(await call("editor_thing"), { "isError": undefined, "value": "editor" });
	// A tool that isn't a page tool (the tab defaults to the editor's, though two tabs answered).
	assert.doesNotMatch(String((await call("architecture_state")).value), /several editor tabs/u);
});

test("the app's logs arrive over its editor tab's link, filed under that tab", async () => {
	app.publish("$sys.log.page", {
		"kind": "log",
		"level": "info",
		"message": "from the app",
		"context": { "source": "page" },
		"time": Date.now(),
		"depth": 0
	});

	const records = await until("the app's record", async () => {
		const { value } = await call("logs_query", { "source": "page" });

		return Array.isArray(value) && value.length > 0
			? value as { "tab"?: string }[]
			: undefined;
	});

	assert.equal(records[0].tab, "ed");
});

test("a query for the app's tab returns the app's records — its window's scope — not the editor tab's around it", async () => {
	const record = (source: string, message: string) => ({
		"kind": "log",
		"level": "info",
		"message": message,
		"context": { "source": source },
		"time": Date.now(),
		"depth": 0
	});

	// As the editor's shell scopes them: the app's page under its window, and the window's own console records.
	app.publish("$sys.log.preview:5173/page", record("preview:5173/page", "the app's page"));
	app.publish("$sys.log.preview:5173", record("preview:5173", "the app's console"));

	const messages = await until("the app's scoped records", async () => {
		const { value } = await call("logs_query", { "from": "app1", "textIncludes": "the app" });

		return Array.isArray(value) && value.length === 2
			? (value as { "message": string }[]).map((entry) => entry.message).sort()
			: undefined;
	});

	assert.deepEqual(messages, ["the app's console", "the app's page"]);

	const { value } = await call("logs_query", { "from": "app1" });

	assert.ok((value as { "source": string }[]).every((entry) => entry.source === "preview:5173" || entry.source.startsWith("preview:5173/")), "nothing of the editor tab's");
	assert.ok(((await call("logs_query", { "from": "ed", "textIncludes": "the app" })).value as unknown[]).length >= 2, "while the editor tab's query still has everything on its link");
});
