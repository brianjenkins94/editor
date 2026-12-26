// The editor tab's own tools (app/tools/: a folder a family) end to end: an MCP client, debug-mcp, and a stand-in editor
// tab serving them as page tools over its root, where stand-ins answer what the editor's own requests would.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHub, serve, websocketTransport } from "@brianjenkins94/hub";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../debug-mcp/src/server";
import { connectTestClient } from "../../debug-mcp/src/testing";
import { OBSERVABILITY_PROTOCOL, servePageToolSet, TAB_DISCOVER, TAB_HERE } from "../../observability/src/index";
import code from "../app/tools/code/tools";
import decisions from "../app/tools/decisions/tools";
import files from "../app/tools/files/tools";
import git from "../app/tools/git/tools";
import { createToolHost, toPageTools } from "../app/tools/page-tools";
import previews from "../app/tools/previews/tools";
import profiles from "../app/tools/profiles/tools";
import runs from "../app/tools/runs/tools";
import script from "../app/tools/script/tools";
import terminal from "../app/tools/terminal/tools";
import work from "../app/tools/work/tools";

// Every family's tools, as the tab serves them (app/tools/index.ts finds the families by a glob Node can't read).
const FAMILIES = [
	code,
	decisions,
	files,
	git,
	previews,
	profiles,
	runs,
	script,
	terminal,
	work
];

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
		const { path } = args as { "path": string };

		read.push(path);

		return { "path": path, "content": "1\thello" };
	});
	serve(root, "terminal.run", () => ({
		"terminal": 1,
		"exitCode": 0,
		"output": "a line of it\n".repeat(50_000)
	}));
	serve(root, "git.pull", () => ({
		"ref": "main",
		"outcome": "fast-forwarded",
		"files": Array.from({ "length": 900 }, (_, index) => `docs/${String(index)}.txt`)
	}));
	serve(root, "git.commit", () => {
		asked.push("git.commit");

		return { "oid": "71cd64f6c6a4a902b3749b5c084354178b4e6c34" };
	});
	serve(root, "code.made", () => {
		asked.push("code.made");

		const problem = { "column": 1, "source": "ts", "code": 2362, "message": "The left-hand side must be a number." };

		return {
			"made": [
				{ ...problem, "file": "src/total.ts", "line": 3, "severity": "error", "by": ["src/rate.ts"] },
				{ ...problem, "file": "src/rate.ts", "line": 1, "severity": "warning", "by": ["src/rate.ts"] },
				{ ...problem, "file": "src/unit.ts", "line": 1, "severity": "error", "by": ["src/unit.ts"] }
			],
			"fixed": [],
			"unchecked": []
		};
	});
	serve(root, "backlog.work", () => {
		asked.push("backlog.work");

		return {
			"summary": "Work: 1 planned.",
			"errors": [],
			"features": [
				{
					"id": "F-1",
					"title": "Subtracting",
					"state": "planned",
					"items": []
				}
			],
			"repository": [],
			"parked": []
		};
	});
	servePageToolSet(root, "t1", toPageTools(FAMILIES.flatMap((family) => family(createToolHost(root)))));
	// (what a page's tab discovery answers)
	root.subscribe(TAB_DISCOVER, (data) => {
		root.publish(TAB_HERE, {
			"query": (data as { "query": unknown }).query,
			"tab": "t1",
			"url": "http://localhost:5173/",
			"title": "editor",
			"visible": true,
			"focused": true,
			"protocol": OBSERVABILITY_PROTOCOL
		});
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

		return listed.includes("files_read")
			? listed
			: undefined;
	});

	for (const name of [
		"files_read",
		"files_write",
		"files_edit",
		"files_glob",
		"files_grep",
		"git_status",
		"git_diff",
		"git_log",
		"git_commit",
		"git_push",
		"work_list",
		"decisions_for",
		"terminal_output",
		"runs_list",
		"runs_stop"
	]) {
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

test("work_list asks what the Backlog pane reads, and its answer comes back", async () => {
	assert.equal((await mcp.call("work_list")).value.features[0].title, "Subtracting");
	assert.deepEqual(asked, ["backlog.work"]);
});

test("an answer an agent can't use whole is cut: a line's output keeps its start and end, and a pull its first files and how many", async () => {
	const ran = (await mcp.call("terminal_run", { "line": "npm test" })).value;
	const pulled = (await mcp.call("git_pull")).value;

	assert.ok(ran.output.length < 31_000, String(ran.output.length));
	assert.match(ran.output, /characters left out here: send the line's output to a file/u);
	assert.equal(ran.exitCode, 0);
	assert.deepEqual([pulled.files.length, pulled.changed, pulled.outcome], [50, 900, "fast-forwarded"]);
});

test("a commit says which errors it brings in, found before it's made, and each is counted among what agents' tool use says", async () => {
	asked.length = 0;

	const { oid, broke } = (await mcp.call("git_commit", { "message": "Rates as text", "files": ["src/rate.ts"] })).value;

	assert.deepEqual(asked, ["code.made", "git.commit"]);
	assert.equal(oid, "71cd64f6c6a4a902b3749b5c084354178b4e6c34");
	assert.deepEqual(broke.map(({ file, line }) => [file, line]), [["src/total.ts", 3]], "neither its warning nor what another file's change broke");

	const caught = (await mcp.call("agent_usage")).value.findings.find(({ kind }) => kind === "caught");

	assert.equal(caught.count, 1);
	assert.match(caught.said, /71cd64f, 1 error: src\/total\.ts:3/u);
});
