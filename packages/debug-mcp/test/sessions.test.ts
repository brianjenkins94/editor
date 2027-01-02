// A second agent session, through the debug-mcp that holds the port (src/sessions.ts, src/relay.ts).
import type { AddressInfo } from "node:net";
import * as assert from "node:assert/strict";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { WebSocket } from "ws";
import { portOf, relay } from "../src/relay";
import { createDebugMcp } from "../src/server";

// (the tools' use these tests make kept nowhere: a test's calls aren't an agent's — relay.ts `usageFile`)
process.env["DEBUG_MCP_USAGE_FILE"] = "none";

// A client whose session is relayed by a debug-mcp that finds `port` taken (bin.ts's second session).
async function relayedClient(port: number, mode: "auto" | "legacy" = "auto") {
	const [ours, theirs] = InMemoryTransport.createLinkedPair();
	const ported = portOf(port);
	const relayed = await relay(theirs, ported.connect, () => {});
	const client = new Client({ "name": "test", "version": "0.0.0" }, {
		"versionNegotiation": { "mode": mode }
	});

	await client.connect(ours);

	return {
		"client": client,
		"ported": ported,
		"close": async () => {
			await client.close();
			await relayed.close();
			await ported.owned()?.close();
		}
	};
}

const names = async (client: Client): Promise<string[]> => (await client.listTools()).tools.map((tool) => tool.name);

test("another session's MCP is never served to a page", async () => {
	const debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	const port = await debugMcp.whenListening;

	try {
		const url = `localhost:${String(port)}/mcp`;
		// (from where the editor is served, whose page may link to debug-mcp as a tab)
		const origin = "http://localhost:5173";
		const socket = new WebSocket("ws://" + url, { "origin": origin });
		const closed = await new Promise((resolve) => { socket.on("close", resolve); });

		assert.equal(closed, 1008);
		assert.equal(debugMcp.sessions(), 0);
		assert.equal((await fetch("http://" + url, { "headers": { "origin": origin } })).status, 403);
	} finally {
		await debugMcp.close();
	}
});

test("another machine can't reach it: a connection to this machine's network address is dropped", async (context) => {
	const address = Object.values(networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal);

	if (address === undefined) {
		context.skip("This machine has no network address.");

		return;
	}

	const debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	const port = await debugMcp.whenListening;

	try {
		await assert.rejects(fetch(`http://${address.address}:${String(port)}/mcp`));
	} finally {
		await debugMcp.close();
	}
});

for (const mode of ["auto", "legacy"] as const) {
	test(`a session whose port is taken relays to the debug-mcp there, and takes the port when it goes (${mode})`, async () => {
		const first = createDebugMcp({ "port": 0, "cdp": false });
		const port = await first.whenListening;
		const second = await relayedClient(port, mode);
		const changed = Promise.withResolvers<void>();

		second.client.setNotificationHandler("notifications/tools/list_changed", () => {
			changed.resolve();
		});

		try {
			if (mode === "auto") {
				await second.client.listen({ "toolsListChanged": true });
			}

			assert.ok((await names(second.client)).includes("logs_query"));
			assert.equal(first.sessions(), 1);
			assert.equal(second.ported.owned(), undefined);

			// (the first session ends: its debug-mcp lets the port go)
			await first.close();

			const answer = await second.client.callTool({ "name": "tree_state", "arguments": {} });

			assert.notEqual(answer.isError, true);
			assert.ok(second.ported.owned() !== undefined, "it took the port");
			await changed.promise;
		} finally {
			await second.close();
		}
	});
}

test("a port another program holds is said in the session's instructions", async () => {
	const other = createServer((_request, response) => {
		response.writeHead(404).end("not here");
	});

	await new Promise<void>((resolve) => {
		other.listen(0, resolve);
	});

	const { port } = other.address() as AddressInfo;
	const session = await relayedClient(port);

	try {
		assert.match(session.client.getInstructions() ?? "", new RegExp(`port ${String(port)} is held by a program that isn't a debug-mcp`, "u"));
		assert.equal(session.ported.owned(), undefined);
	} finally {
		await session.close();
		other.close();
	}
});
