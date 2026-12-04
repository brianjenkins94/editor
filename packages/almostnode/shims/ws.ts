/**
 * ws (WebSocket) shim for browser environment
 * Used by Vite for HMR (Hot Module Replacement)
 */

import { EventEmitter } from "./events";

// Polyfill for CloseEvent (not available in Node.js)
const CloseEventPolyfill = typeof CloseEvent !== "undefined"
	? CloseEvent
	: class CloseEvent extends Event {
		public code: number;
		public reason: string;
		public wasClean: boolean;
		public constructor(type: string, init?: { "code"?: number; "reason"?: string; "wasClean"?: boolean }) {
			super(type);
			this.code = init?.code ?? 1000;
			this.reason = init?.reason ?? "";
			this.wasClean = init?.wasClean ?? true;
		}
	};

// Polyfill for MessageEvent (not available in Node.js)
const MessageEventPolyfill = typeof MessageEvent !== "undefined"
	? MessageEvent
	: class MessageEvent extends Event {
		public data: unknown;
		public constructor(type: string, init?: { "data"?: unknown }) {
			super(type);
			this.data = init?.data;
		}
	};

// Message channel for communication between WebSocket server and clients
let messageChannel: BroadcastChannel | null = null;

try {
	messageChannel = new BroadcastChannel("vite-ws-channel");
	// (in Node, an open channel keeps the process running: one nothing has used yet shouldn't)
	(messageChannel as BroadcastChannel & { "unref"?: () => void }).unref?.();
} catch {
  // BroadcastChannel not available in some environments
}

function emitClientMessage(client: WebSocket, data: unknown): void {
	// Broadcast to server-side handlers
	const msgEvent = new MessageEventPolyfill("message", { "data": data });

	client.emit("message", msgEvent);
}

// Track all server instances
const servers = new Map<string, WebSocketServer>();
let clientIdCounter = 0;

export class WebSocket extends EventEmitter {
	public static readonly CONNECTING = 0;
	public static readonly OPEN = 1;
	public static readonly CLOSING = 2;
	public static readonly CLOSED = 3;

	public readonly CONNECTING = WebSocket.CONNECTING;
	public readonly OPEN = WebSocket.OPEN;
	public readonly CLOSING = WebSocket.CLOSING;
	public readonly CLOSED = WebSocket.CLOSED;

	public readyState: number = WebSocket.CONNECTING;
	public url: string;
	public protocol = "";
	public extensions = "";
	public bufferedAmount = 0;
	public binaryType: "blob" | "arraybuffer" = "blob";

  // Event handler properties
	public onopen: ((event: Event) => void) | null = null;
	public onclose: ((event: CloseEvent) => void) | null = null;
	public onerror: ((event: Event) => void) | null = null;
	public onmessage: ((event: MessageEvent) => void) | null = null;

	private readonly _id: string;
	private _server: WebSocketServer | null = null;
	private _nativeWs: globalThis.WebSocket | null = null;

	public constructor(url: string, protocols?: string | string[]) {
		super();
		this.url = url;
		clientIdCounter += 1;
		this._id = `client-${clientIdCounter}`;

		if (protocols) {
			this.protocol = Array.isArray(protocols)
				? protocols[0]
				: protocols;
		}

    // Connect asynchronously
		setTimeout(() => {
			this.startConnection();
		}, 0);
	}

	public send(data: string | ArrayBuffer | Uint8Array): void {
		if (this.readyState !== WebSocket.OPEN) {
			throw new Error("WebSocket is not open");
		}

    // If connected to native WebSocket (external server)
		if (this._nativeWs) {
			this._nativeWs.send(data);

			return;
		}

    // If connected to internal server
		if (this._server) {
			emitClientMessage(this, data);

			return;
		}

    // Send via BroadcastChannel
		if (messageChannel) {
			messageChannel.postMessage({
				"type": "message",
				"clientId": this._id,
				"url": this.url,
				"payload": data
			});
		}
	}

	public close(code?: number, reason?: string): void {
		if (this.readyState === WebSocket.CLOSED || this.readyState === WebSocket.CLOSING) {
			return;
		}

		this.readyState = WebSocket.CLOSING;

    // If connected to native WebSocket, close it (onclose handler emits events)
		if (this._nativeWs) {
			this._nativeWs.close(code, reason);

			return;
		}

		if (messageChannel) {
			messageChannel.postMessage({
				"type": "disconnect",
				"clientId": this._id,
				"url": this.url,
				"code": code,
				"reason": reason
			});
		}

		setTimeout(() => {
			this.readyState = WebSocket.CLOSED;
			const closeEvent = new CloseEventPolyfill("close", {
				"code": code || 1000,
				"reason": reason || "",
				"wasClean": true
			});

			this.emit("close", closeEvent);
			if (this.onclose) {
				this.onclose(closeEvent);
			}
		}, 0);
	}

	/* eslint-disable ts/class-methods-use-this -- ws's API is instance methods, and a socket in the editor has no heartbeat */
	public ping(): void {
    // No-op in browser
	}

	public pong(): void {
    // No-op in browser
	}
	/* eslint-enable ts/class-methods-use-this */

	public terminate(): void {
		if (this._nativeWs) {
			this._nativeWs.close();
			this._nativeWs = null;
		}

		this.readyState = WebSocket.CLOSED;
		const closeEvent = new CloseEventPolyfill("close", {
			"code": 1006,
			"reason": "Connection terminated",
			"wasClean": false
		});

		this.emit("close", closeEvent);
		if (this.onclose) {
			this.onclose(closeEvent);
		}
	}

  // For internal server use
	public setServer(server: WebSocketServer): void {
		this._server = server;
	}

	public receiveMessage(data: unknown): void {
		const msgEvent = new MessageEventPolyfill("message", { "data": data });

		this.emit("message", msgEvent);
		if (this.onmessage) {
			this.onmessage(msgEvent as unknown as MessageEvent);
		}
	}

	private startConnection(): void {
    // For internal WebSocket connections (from server to client), connect immediately
		if (this.url.startsWith("internal://")) {
			this.readyState = WebSocket.OPEN;
			this.emit("open");
			if (this.onopen) {
				this.onopen(new Event("open"));
			}

			return;
		}

    // For external WebSocket connections, use the browser's native WebSocket.
    // This allows libraries like the Convex CLI (which require('ws')) to
    // communicate with real remote servers.
		if (this.url.startsWith("ws://") || this.url.startsWith("wss://")) {
			this.startNativeConnection();

			return;
		}

    // For all other URLs, use BroadcastChannel (internal Vite HMR)
		if (!messageChannel) {
			setTimeout(() => {
				this.readyState = WebSocket.OPEN;
				this.emit("open");
				if (this.onopen) {
					this.onopen(new Event("open"));
				}
			}, 0);

			return;
		}

    // Try to connect to a server via BroadcastChannel
		messageChannel.postMessage({
			"type": "connect",
			"clientId": this._id,
			"url": this.url
		});

    // Listen for responses
		const channel = messageChannel;
		const handler = (event: MessageEvent) => {
			const { data } = event;

			if (data.targetClient !== this._id) {
				return;
			}

			switch (data.type) {
				case "connected":
					this.readyState = WebSocket.OPEN;
					this.emit("open");
					if (this.onopen) {
						this.onopen(new Event("open"));
					}

					break;

				case "message": {
					const msgEvent = new MessageEventPolyfill("message", { "data": data.payload });

					this.emit("message", msgEvent);
					if (this.onmessage) {
						this.onmessage(msgEvent as unknown as MessageEvent);
					}

					break;
				}

				case "close": {
					this.readyState = WebSocket.CLOSED;
					const closeEvent = new CloseEventPolyfill("close", {
						"code": data.code || 1000,
						"reason": data.reason || "",
						"wasClean": true
					});

					this.emit("close", closeEvent);
					if (this.onclose) {
						this.onclose(closeEvent);
					}

					channel.removeEventListener("message", handler);
					break;
				}

				case "error": {
					const errorEvent = new Event("error");

					this.emit("error", errorEvent);
					if (this.onerror) {
						this.onerror(errorEvent);
					}

					break;
				}

				default:
					break;
			}
		};

		channel.addEventListener("message", handler);

    // Connection timeout
		setTimeout(() => {
			if (this.readyState === WebSocket.CONNECTING) {
        // No server responded, act as if connected (for standalone client use)
				this.readyState = WebSocket.OPEN;
				this.emit("open");
				if (this.onopen) {
					this.onopen(new Event("open"));
				}
			}
		}, 100);
	}

	private startNativeConnection(): void {
    // Check that the browser's native WebSocket is available and is not our own shim.
    // Only use native WebSocket in a real browser — Node.js 21+ has native WebSocket
    // but it connects to real servers, which breaks tests and isn't what the shim needs.
		const isBrowser = typeof window !== "undefined" && typeof window.document !== "undefined";
		const NativeWS = isBrowser && typeof globalThis.WebSocket === "function" && globalThis.WebSocket !== (WebSocket as unknown)
			? globalThis.WebSocket
			: null;

		if (!NativeWS) {
      // No native WebSocket (test env, Node.js, etc.) — act as if connected
			setTimeout(() => {
				this.readyState = WebSocket.OPEN;
				this.emit("open");
				if (this.onopen) {
					this.onopen(new Event("open"));
				}
			}, 0);

			return;
		}

		try {
			this._nativeWs = new NativeWS(this.url);
			this._nativeWs.binaryType = this.binaryType === "arraybuffer"
				? "arraybuffer"
				: "blob";
		} catch {
			this.readyState = WebSocket.CLOSED;
			const errorEvent = new Event("error");

			this.emit("error", errorEvent);
			if (this.onerror) {
				this.onerror(errorEvent);
			}

			return;
		}

		this._nativeWs.onopen = () => {
			this.readyState = WebSocket.OPEN;
			this.emit("open");
			if (this.onopen) {
				this.onopen(new Event("open"));
			}
		};

		this._nativeWs.onmessage = (event: globalThis.MessageEvent) => {
			const msgEvent = new MessageEventPolyfill("message", { "data": event.data });

			this.emit("message", msgEvent);
			if (this.onmessage) {
				this.onmessage(msgEvent as unknown as MessageEvent);
			}
		};

		this._nativeWs.onclose = (event: globalThis.CloseEvent) => {
			this.readyState = WebSocket.CLOSED;
			this._nativeWs = null;
			const closeEvent = new CloseEventPolyfill("close", {
				"code": event.code,
				"reason": event.reason,
				"wasClean": event.wasClean
			});

			this.emit("close", closeEvent);
			if (this.onclose) {
				this.onclose(closeEvent);
			}
		};

		this._nativeWs.onerror = () => {
			const errorEvent = new Event("error");

			this.emit("error", errorEvent);
			if (this.onerror) {
				this.onerror(errorEvent);
			}
		};
	}
}

export interface ServerOptions {
	"host"?: string;
	"port"?: number;
	"server"?: unknown; // HTTP server
	"noServer"?: boolean;
	"path"?: string;
	"clientTracking"?: boolean;
	"perMessageDeflate"?: boolean | object;
	"maxPayload"?: number;
}

export class WebSocketServer extends EventEmitter {
	public clients = new Set<WebSocket>();
	public options: ServerOptions;
	private readonly _path: string;
	private _channelHandler: ((event: MessageEvent) => void) | null = null;

	public constructor(options: ServerOptions = {}) {
		super();
		this.options = options;
		this._path = options.path || "/";

    // If not noServer, set up listening
		if (!options.noServer) {
			this.startListening();
		}

    // Register server
		servers.set(this._path, this);
	}

	public handleUpgrade(
		request: unknown,
		socket: unknown,
		head: unknown,
		callback: (ws: WebSocket, request: unknown) => void
	): void {
    // Create WebSocket for this upgrade
		const ws = new WebSocket("internal://" + this._path);

		ws.setServer(this);

		if (this.options.clientTracking !== false) {
			this.clients.add(ws);
		}

    // Async callback
		setTimeout(() => {
			callback(ws, request);
			this.emit("connection", ws, request);
		}, 0);
	}

	public close(callback?: () => void): void {
    // Close all clients
		for (const client of this.clients) {
			client.close(1001, "Server shutting down");
		}

		this.clients.clear();

    // Remove from registry
		servers.delete(this._path);

    // Remove channel listener
		if (this._channelHandler && messageChannel) {
			messageChannel.removeEventListener("message", this._channelHandler);
			this._channelHandler = null;
		}

		this.emit("close");

		if (callback) {
			setTimeout(callback, 0);
		}
	}

	public address(): { "port": number; "family": string; "address": string } | null {
		return {
			"port": this.options.port || 0,
			"family": "IPv4",
			"address": this.options.host || "0.0.0.0"
		};
	}

	private startListening(): void {
		if (!messageChannel) {
			return;
		}

		const channel = messageChannel;

		this._channelHandler = (event: MessageEvent) => {
			const { data } = event;

			if (data.type === "connect") {
        // Create a new WebSocket for this client
				const ws = new WebSocket("internal://" + this._path);

				ws.setServer(this);
				(ws as unknown as { "clientId": string }).clientId = data.clientId;
				this.clients.add(ws);

        // Notify client of connection
				channel.postMessage({
					"type": "connected",
					"targetClient": data.clientId
				});

        // Emit connection event
				this.emit("connection", ws, { "url": data.url });
			}

			if (data.type === "message") {
        // Find the client and deliver the message
				for (const client of this.clients) {
					if ((client as unknown as { "clientId": string }).clientId === data.clientId) {
						client.receiveMessage(data.payload);
						break;
					}
				}
			}

			if (data.type === "disconnect") {
				for (const client of this.clients) {
					if ((client as unknown as { "clientId": string }).clientId === data.clientId) {
						client.close(data.code, data.reason);
						this.clients.delete(client);
						break;
					}
				}
			}
		};

		channel.addEventListener("message", this._channelHandler);
	}
}

// Export WebSocket and Server
export default WebSocket;
export const Server = WebSocketServer;

// Additional exports for compatibility
export function createWebSocketStream() {
	throw new Error("createWebSocketStream is not supported in browser");
}
