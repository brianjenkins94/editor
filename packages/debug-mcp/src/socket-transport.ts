import type { Transport } from "@modelcontextprotocol/server";
import type { WebSocket } from "ws";

// An MCP session's messages over a WebSocket, one in each of its own, whichever version of the protocol they're in.
export function socketTransport(socket: WebSocket): Transport {
	const transport: Transport = {
		"start": async () => new Promise<void>((resolve, reject) => {
			if (socket.readyState === socket.OPEN) {
				socket.resume();
				resolve();

				return;
			}

			socket.once("open", resolve);
			socket.once("error", reject);
		}),
		"send": async (message) => new Promise<void>((resolve, reject) => {
			socket.send(JSON.stringify(message), (error) => {
				if (error instanceof Error) {
					reject(error);
				} else {
					resolve();
				}
			});
		}),
		"close": async () => { socket.close(); }
	};

	// (what comes before whoever serves it has started waits: ws drops what nothing listens for)
	socket.pause();
	socket.on("message", (data) => { transport.onmessage?.(JSON.parse(String(data))); });
	socket.on("error", (error) => { transport.onerror?.(error); });
	socket.on("close", () => { transport.onclose?.(); });

	return transport;
}
