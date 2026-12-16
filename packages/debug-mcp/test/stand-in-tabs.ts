import type { Hub } from "@brianjenkins94/hub";
import { createHub, portTransport, websocketTransport } from "@brianjenkins94/hub";

import { createArchReporter } from "../../observability/src/arch";
import { TAB_DISCOVER, TAB_HERE } from "../../observability/src/tabs";
import { createDebugMcp } from "../src/server";
import { connectTestClient } from "../src/testing";

// A debug-mcp on a port of its own, and the stand-in tabs a test links to it over real WebSockets.
export async function standInTabs() {
	const debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	const port = await debugMcp.whenListening;
	const { client, call } = await connectTestClient(debugMcp);
	const sockets = new Map<string, WebSocket>();
	const roots = new Map<string, Hub>();
	const channels: MessageChannel[] = [];
	const disposers: (() => void)[] = [];

	async function connect(hub: Hub, tab: string): Promise<void> {
		const socket = new WebSocket("ws://localhost:" + String(port));

		await new Promise((resolve) => {
			socket.addEventListener("open", resolve, { "once": true });
		});
		await hub.link(websocketTransport(socket)).ready;
		sockets.set(tab, socket);
	}

	// A tab: a `root` hub (the same id in every tab) with a worker hub `worker` under it, both reporting their
	// architecture, answering discovery as `tab`, with a log line and a span still open from `root`.
	async function openTab(tab: string, worker: string, protocol?: number): Promise<void> {
		const root = createHub({ "id": "root" });
		const child = createHub({ "id": worker });
		const channel = new MessageChannel();

		channels.push(channel);
		root.link(portTransport(channel.port1));
		child.link(portTransport(channel.port2));

		for (const hub of [root, child]) {
			disposers.push(createArchReporter(hub).dispose);
		}

		root.subscribe(TAB_DISCOVER, function(data) {
			root.publish(TAB_HERE, {
				"query": (data as { "query": string }).query,
				"tab": tab,
				"url": "http://localhost:5180/" + tab,
				"title": tab,
				"visible": true,
				"focused": false,
				...protocol === undefined
					? {}
					: { "protocol": protocol }
			});
		});
		await connect(root, tab);
		roots.set(tab, root);
		root.publish("$sys.log.root", {
			"kind": "log",
			"level": "info",
			"message": "hello from " + tab,
			"context": { "source": "root" },
			"time": Date.now(),
			"depth": 0
		});
		// (the same span id in every tab: ids are per context, and the contexts share a name)
		root.publish("$sys.log.root", {
			"kind": "span-open",
			"level": "info",
			"message": "load",
			"span": "load",
			"spanId": "s1",
			"context": { "source": "root" },
			"time": Date.now(),
			"depth": 0
		});
	}

	async function close(): Promise<void> {
		for (const dispose of disposers) {
			dispose();
		}

		for (const { port1, port2 } of channels) {
			port1.close();
			port2.close();
		}

		for (const socket of sockets.values()) {
			socket.close();
		}

		await client.close();
		await debugMcp.close();
	}

	return {
		"debugMcp": debugMcp,
		"call": call,
		"connect": connect,
		"openTab": openTab,
		"roots": roots,
		"sockets": sockets,
		"close": close
	};
}
