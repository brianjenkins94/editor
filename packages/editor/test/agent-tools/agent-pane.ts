// An agent's calls beside the editor (shell/agent.ts, F-139): the pane opens as one's held, which waits there for the
// person, and it says how each went.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/agent-pane.ts
import assert from "node:assert/strict";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { relayWebSocket } from "@brianjenkins94/util/playwright/relay";
import { until } from "@brianjenkins94/util/until";

import { INSPECTOR_PATH } from "../../../debug-mcp/src/hold";
import { createDebugMcp } from "../../../debug-mcp/src/server";
import { connectTestClient } from "../../../debug-mcp/src/testing";
import { startSession, URL_UNDER_TEST } from "../architecture-harness";

let debugMcp;
let mcp;
let projects: string;
let session;

before(async () => {
	projects = await fs.mkdtemp(path.join(fs.tmpdir(), "agent-pane-"));
	debugMcp = createDebugMcp({
		"port": 0,
		"cdp": false,
		"reader": { "root": "/code/editor", "projects": projects }
	});

	const port = await debugMcp.whenListening;

	mcp = await connectTestClient(debugMcp);
	session = await startSession({
		"debugMcp": "external",
		"debugMcpPort": port,
		// (the session's own relay takes every link to the tabs' path)
		"prepare": (context) => relayWebSocket(context, new RegExp(":7378" + INSPECTOR_PATH, "u"), `ws://localhost:${String(port)}${INSPECTOR_PATH}`)
	});
});

after(async () => {
	await mcp?.client.close();
	await session?.close("agent-pane");
	await debugMcp?.close();
	await fs.rm(projects, { "recursive": true, "force": true });
});

test("a held call opens the pane and waits there for the person, and each says how it went", async () => {
	const { page } = session;
	const list = page.locator("titled-pane[heading=Agent] activity-row");
	const row = (text: string) => list.filter({ "hasText": text });

	await until("the editor's tools", async () => ((await mcp.client.listTools()).tools.some(({ name }) => name === "files_glob")
		? true
		: undefined), { "timeoutMs": 60_000 });
	await page.locator("[title='Toggle agent panel']").first().waitFor({ "timeout": 30_000 });
	// Not held, it's only shown.
	assert.notEqual((await mcp.call("files_glob", { "pattern": "one/**" })).isError, true);
	await row("one/**").waitFor({ "state": "attached" });
	assert.equal(await row("one/**").isVisible(), false);

	await page.locator("[title='Toggle agent panel']").first().click();
	await page.locator("icon-button[icon=pause]").click();
	await until("the hold reaches debug-mcp", () => (debugMcp.inspectors.inspect().links.some(({ remoteInterest }) => remoteInterest.some((subject) => subject.includes("agent.hold.")))
		? true
		: undefined));

	await page.locator("[title='Collapse agent panel']").click();

	const denied = mcp.call("files_glob", { "pattern": "two/**" });

	await row("two/**").locator("wa-button", { "hasText": "Deny" }).click({ "timeout": 30_000 });
	assert.match(String((await denied).value), /denied files_glob/u);

	const allowed = mcp.call("files_glob", { "pattern": "three/**" });

	await row("three/**").locator("wa-button", { "hasText": "Allow" }).click({ "timeout": 30_000 });
	assert.notEqual((await allowed).isError, true);

	assert.match(await row("one/**").innerText(), /0 files/u);
	assert.match(await row("two/**").innerText(), /denied/u);
	assert.match(await row("three/**").innerText(), /0 files[\s\S]*allowed/u);

	// Cleared, the list keeps the one that's waiting.
	const kept = mcp.call("files_glob", { "pattern": "four/**" });

	await row("four/**").locator("wa-button", { "hasText": "Allow" }).waitFor({ "timeout": 30_000 });
	await page.locator("icon-button[label=Clear]").click();
	assert.equal(await list.count(), 1);
	await row("four/**").locator("wa-button", { "hasText": "Allow" }).click();
	assert.notEqual((await kept).isError, true);
});

test("the agent's session opens in a window: what was said, and what each turn took", async () => {
	const { page } = session;
	const own = `http://localhost:${String(await debugMcp.whenListening)}`;
	const line = (type: string, second: number, rest: object) => JSON.stringify({ "type": type, "timestamp": new Date(Date.UTC(2026, 11, 31, 9, 0, second)).toISOString(), ...rest }) + "\n";
	const said = (second: number, text: string) => line("user", second, { "origin": { "kind": "human" }, "message": { "content": text } });
	const replied = (second: number, id: string, reason: string, ...content: object[]) => line("assistant", second, { "message": { "id": id, "stop_reason": reason, "usage": { "input_tokens": 100, "output_tokens": 40, "cache_read_input_tokens": 2000 }, "content": content } });

	await fs.mkdir(path.join(projects, "-code-editor"));
	await fs.writeFile(path.join(projects, "-code-editor", "mine.jsonl"), [
		said(0, "move the file"),
		replied(4, "one", "tool_use", { "type": "tool_use", "id": "call", "name": "Bash", "input": { "command": "mv a b" } }),
		line("user", 6, { "message": { "content": [{ "type": "tool_result", "tool_use_id": "call", "is_error": true, "content": "no such file" }] } }),
		replied(9, "two", "end_turn", { "type": "text", "text": "There's no file a. Should I make it?" }),
		said(20, "yes"),
		replied(24, "three", "end_turn", { "type": "text", "text": "Made it." })
	].join(""));
	// (this page's debug-mcp is at 7378, as far as it knows)
	await page.route("http://localhost:7378/reader/**", async (route) => {
		const request = route.request();

		await route.fulfill({
			"response": await route.fetch({
				"url": request.url().replace("http://localhost:7378", own),
				"headers": { ...request.headers(), "origin": own }
			})
		});
	});

	await page.locator("icon-button[icon=message-square]").click();

	const inside = page.locator("app-window[label='Agent session']").frameLocator("iframe");

	await inside.getByText("Made it.").waitFor({ "timeout": 60_000 });
	assert.deepEqual(await inside.locator("chat-message[own]").evaluateAll((messages) => messages.map((message) => message.querySelector("chat-bubble").textContent)), ["move the file", "yes"]);
	assert.deepEqual(await inside.locator("turn-cost activity-row").evaluateAll((rows) => rows.map((row) => [row.getAttribute("label"), row.getAttribute("summary"), row.getAttribute("status")])), [
		["The whole session", "1 call · 120 written · 6K read again · 8 wasted", "1 failed"],
		["This turn", "1 call · 80 written · 4K read again · 8 wasted", "1 failed"],
		["This turn", "0 calls · 40 written · 2K read again", null]
	]);

	// A second click brings the same one forward.
	await page.locator("icon-button[icon=message-square]").click();
	assert.equal(await page.locator("app-window[label='Agent session']").count(), 1);

	// What's asked in it is about what's in front of the person in the editor, and its answer comes there.
	await session.request("files.write", { "path": "asked/add.ts", "content": "export const add = 1;\n" }, 30_000);
	await session.open("asked/add.ts");
	await inside.locator("inline-form textarea").fill("What is this for?");
	await inside.locator("inline-form").getByRole("button", { "name": "Ask" }).click();
	await inside.getByText("asked/add.ts:1").waitFor({ "timeout": 30_000 });

	const { asks } = (await debugMcp.asks.list())[0];

	assert.equal(asks.text, "What is this for?");
	assert.equal(asks.looking.path, "asked/add.ts");
	assert.notEqual((await mcp.call("jobs_answer", { "question": asks.id, "answer": "It **adds**." })).isError, true);
	await inside.locator("chat-message strong", { "hasText": "adds" }).waitFor({ "timeout": 30_000 });
});

test("where the address asks for a debug-mcp that isn't linked, the pane is there and says why: the browser hasn't allowed it, or it isn't running", async () => {
	const context = session.page.context();
	const why = async (state?: string) => {
		const page = await context.newPage();

		// (no debug-mcp answers this page)
		await page.routeWebSocket(/:7399/u, (socket) => { socket.close(); });
		await page.addInitScript((given) => {
			navigator.permissions.query = async ({ name }) => {
				if (given === undefined || String(name) !== "local-network-access") {
					throw new TypeError(`${name} isn't a permission here`);
				}

				return { "state": given } as PermissionStatus;
			};
		}, state);
		await page.goto(`${URL_UNDER_TEST}?instance=why-${state ?? "none"}&debug&debug-mcp-port=7399`);

		await page.locator("[title='Toggle agent panel']").first().click({ "timeout": 60_000 });

		const line = page.locator("titled-pane[heading=Agent] status-line");

		await line.filter({ "hasText": "Not linked" }).waitFor({ "timeout": 30_000 });

		const text = await line.innerText();

		await page.close();

		return text;
	};

	assert.match(await why("prompt"), /waiting for you to allow this page to reach this computer/u);
	assert.match(await why("denied"), /doesn't let this page reach this computer/u);
	assert.match(await why(), /is debug-mcp running at ws:\/\/localhost:7399/u);
});
