// What agents' tool use says is shown in the editor, as debug-mcp's agent_usage answers it: Developer: Show Agents'
// Tool Use asks debug-mcp for agent.tools over the page's link.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.mjs test/agent-tools/agent-usage.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { createDebugMcp } from "../../../debug-mcp/src/server.ts";
import { startSession } from "../architecture-harness.mjs";

let debugMcp;
let session;
let port;

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	port = await debugMcp.whenListening;
	session = await startSession({ "debugMcp": "external", "debugMcpPort": port });
});

after(async () => {
	await session?.close("agent-usage");
	await debugMcp?.close();
});

test("each tool an agent used is listed in the editor, with how it went", async () => {
	// (a call around the editor, as Claude Code's hook reports it)
	for (const ok of [true, false]) {
		await fetch(`http://127.0.0.1:${String(port)}/agent/tool`, {
			"method": "POST",
			"body": JSON.stringify({ "phase": "end", "tool": "Bash", "ok": ok })
		});
	}

	await session.command("Developer: Show Agents' Tool Use");

	const workbench = session.page.frames().find((frame) => frame.url().includes("/__vscode__/host.html"));
	const row = workbench.locator(".quick-input-list .monaco-list-row", { "hasText": "Bash" });

	await row.waitFor({ "timeout": 30_000 });
	assert.match(await row.textContent(), /2 calls, 1 failed/u);
});
