// The editor tab's own tools (app/tools/: a folder a family) end to end: an MCP client, debug-mcp, and a stand-in editor
// tab serving them as page tools over its root, where stand-ins answer what the editor's own requests would.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHub, serve, websocketTransport } from "@brianjenkins94/hub";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../debug-mcp/src/server.ts";
import { connectTestClient } from "../../debug-mcp/src/testing.ts";
import { OBSERVABILITY_PROTOCOL, servePageToolSet, TAB_DISCOVER, TAB_HERE } from "../../observability/src/index.ts";
import code from "../app/tools/code/tools.ts";
import decisions from "../app/tools/decisions/tools.ts";
import files from "../app/tools/files/tools.ts";
import git from "../app/tools/git/tools.ts";
import { createToolHost, toPageTools } from "../app/tools/page-tools.ts";
import previews from "../app/tools/previews/tools.ts";
import profiles from "../app/tools/profiles/tools.ts";
import runs from "../app/tools/runs/tools.ts";
import script from "../app/tools/script/tools.ts";
import terminal from "../app/tools/terminal/tools.ts";
import work from "../app/tools/work/tools.ts";

// Every family's tools, as the tab serves them (app/tools/index.ts finds the families by a glob Node can't read).
const FAMILIES = [code, decisions, files, git, previews, profiles, runs, script, terminal, work];

let debugMcp;
let mcp;
let socket;
const read = [];
const asked = [];

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });

	const port = await debugMcp.whenListening;
	const root = createHub({ "id": "root" });

	serve(root, "files.read", (args) => {
		read.push(args.path);

		return { "path": args.path, "content": "1\thello" };
	});
	serve(root, "backlog.work", () => {
		asked.push("backlog.work");

		return { "summary": "Work: 1 planned.", "errors": [], "features": [{ "id": "F-1", "title": "Subtracting", "state": "planned", "items": [] }], "repository": [], "parked": [] };
	});
	servePageToolSet(root, "t1", toPageTools(FAMILIES.flatMap((family) => family(createToolHost(root)))));
	// (what a page's tab discovery answers)
	root.subscribe(TAB_DISCOVER, (data) => {
		root.publish(TAB_HERE, { "query": data.query, "tab": "t1", "url": "http://localhost:5173/", "title": "editor", "visible": true, "focused": true, "protocol": OBSERVABILITY_PROTOCOL });
	});

	socket = new WebSocket(`ws://localhost:${String(port)}`);
	await new Promise((resolve) => {
		socket.addEventListener("open", resolve, { "once": true });
	});
	await root.link(websocketTransport(socket)).ready;
	mcp = await connectTestClient(debugMcp);
});

after(async () => {
	socket?.close();
	await mcp?.close();
	await debugMcp?.close();
});

test("the editor's tools are listed while its tab is connected, each named <family>_<verb>", async () => {
	const names = await until("the tab's tools", async () => {
		const listed = (await mcp.client.listTools()).tools.map((tool) => tool.name);

		return listed.includes("files_read") ? listed : undefined;
	});

	for (const name of ["files_read", "files_write", "files_edit", "files_glob", "files_grep", "git_status", "git_diff", "git_log", "git_commit", "git_push", "work_list", "decisions_for", "terminal_output", "runs_list", "runs_stop"]) {
		assert.ok(names.includes(name), `${name} in ${names.join(", ")}`);
	}

	for (const name of names) {
		assert.match(name, /^[a-z]+_[a-z]+$/u, name);
	}
});

test("a tool asks the request the editor answers: files_read the tab's tree, and its answer comes back", async () => {
	assert.deepEqual((await mcp.call("files_read", { "path": "src/index.ts" })).value, { "path": "src/index.ts", "content": "1\thello" });
	assert.deepEqual(read, ["src/index.ts"]);
});

test("work_list asks what Backlog: Show Work reads, and its answer comes back", async () => {
	assert.equal((await mcp.call("work_list")).value.features[0].title, "Subtracting");
	assert.deepEqual(asked, ["backlog.work"]);
});
