// An agent's calls beside the editor (shell/agent.ts, F-139): the pane opens as one's held, which waits there for the
// person, and it says how each went.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/agent-pane.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { relayWebSocket } from "@brianjenkins94/util/playwright/relay";
import { until } from "@brianjenkins94/util/until";

import { INSPECTOR_PATH } from "../../../debug-mcp/src/hold";
import { createDebugMcp } from "../../../debug-mcp/src/server";
import { connectTestClient } from "../../../debug-mcp/src/testing";
import { startSession, URL_UNDER_TEST } from "../architecture-harness";

let debugMcp;
let mcp;
let session;

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });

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
