// The sockets a run opens to somewhere outside the tab (F-102).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/sockets.ts
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { build } from "esbuild";
import { EMPTY_POLICY, withRule } from "@brianjenkins94/util/silo/policy";
import { sharedSession } from "../architecture-harness";

const session = sharedSession("sockets");
const write = async (path: string, content: string) => session.request("files.write", { "path": path, "content": content }, 30_000);

const program = (said: string): string => [
	"import WebSocket from \"ws\";",
	"",
	"const socket = new WebSocket(\"ws://127.0.0.1:PORT/\");",
	"",
	`socket.on("open", () => { socket.send(${JSON.stringify(said)}); });`,
	"socket.on(\"message\", (data) => { console.log(String(data)); socket.close(4001); });",
	"socket.on(\"close\", (code) => { console.log(\"closed \" + code); });",
	"socket.on(\"error\", (error) => { console.log(\"failed \" + error.message); });",
	""
].join("\n");

test("a package's WebSocket client reaches a server outside the tab once the policy allows it, and nothing when it doesn't", async () => {
	const require = createRequire(new URL("../../../almostnode/package.json", import.meta.url));
	const { WebSocketServer } = require("ws") as { "WebSocketServer": new (options: { "port": number }) => { "address": () => { "port": number }; "clients": Set<unknown>; "on": (event: string, listener: (...given: any[]) => void) => void; "close": () => void } };
	const server = new WebSocketServer({ "port": 0 });
	let connected = 0;

	server.on("connection", function(socket) {
		connected += 1;
		socket.on("message", (data) => {
			socket.send(`echo ${String(data)}`);
		});
	});

	try {
		const { port } = server.address();
		const { outputFiles } = await build({ "entryPoints": [require.resolve("ws")], "bundle": true, "platform": "node", "format": "cjs", "external": ["bufferutil", "utf-8-validate"], "write": false });

		await write("sockets/node_modules/ws/package.json", JSON.stringify({ "name": "ws", "version": "8.0.0", "main": "index.js" }));
		await write("sockets/node_modules/ws/index.js", outputFiles[0].text);
		await write("sockets/client.mjs", program("hi").replace("PORT", String(port)));
		await write(".silo/policy.json", JSON.stringify(withRule(EMPTY_POLICY, "net", `ws://127.0.0.1:${String(port)}/`, "deny")));

		const refused = await session.request("run.file", { "path": "sockets/client.mjs" }, 60_000);

		assert.match(refused.output.join("\n"), /failed Unable to connect/u, JSON.stringify(refused));
		assert.equal(connected, 0);

		await write(".silo/policy.json", JSON.stringify(withRule(EMPTY_POLICY, "net", `ws://127.0.0.1:${String(port)}/`, "allow")));

		const reached = await session.request("run.file", { "path": "sockets/client.mjs" }, 60_000);

		assert.deepEqual([reached.exit, reached.output], [0, ["echo hi", "closed 4001"]], JSON.stringify(reached));
	} finally {
		server.close();
	}
});
