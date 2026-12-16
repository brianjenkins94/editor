import type { FromPage, ToPage } from "../shared/socket-gate";
import { socketsOf } from "../shared/virtual-path";

// A run's server, as the sockets of a preview's page reach it (shared/socket-gate.ts): each a socket of `Loopback`'s to its
// port, its messages on a channel of the port's. The lock is the run's while it serves, so a page hears the server go,
// however the run ended.
export function serveSockets(Loopback: typeof WebSocket, tab: string, port: number): () => void {
	const name = socketsOf(tab, port);
	const open = new Map<string, WebSocket>();
	const closed = Promise.withResolvers<void>();

	void navigator.locks.request(name, async function() {
		const channel = new BroadcastChannel(name);

		function say(message: ToPage): void {
			channel.postMessage(message);
		}

		channel.onmessage = function(event: MessageEvent) {
			const message = event.data as FromPage;
			const { id } = message;

			if ("open" in message) {
				const socket = new Loopback(`ws://localhost:${String(port)}${message.open}`, message.protocols);

				socket.binaryType = "arraybuffer";
				socket.onopen = function() {
					say({ "to": id, "opened": socket.protocol });
				};

				socket.onmessage = function({ data }: MessageEvent) {
					say({ "to": id, "data": data as string | ArrayBuffer });
				};

				socket.onclose = function({ code, reason, wasClean }: CloseEvent) {
					open.delete(id);
					say({
						"to": id,
						"closed": { "code": code, "reason": reason, "wasClean": wasClean }
					});
				};

				open.set(id, socket);
			} else if ("send" in message) {
				open.get(id)?.send(message.send);
			} else if ("close" in message) {
				open.get(id)?.close(...message.close);
			}
		};

		await closed.promise;
		channel.close();
	});

	return closed.resolve;
}
