/**
 * Node.js net module shim
 * Basic Socket and Server classes for virtual networking
 */

import type { EventListener } from "./process";
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import { isEntry } from "@brianjenkins94/util/env";

export interface AddressInfo {
	"address": string;
	"family": string;
	"port": number;
}

export interface SocketOptions {
	"allowHalfOpen"?: boolean;
	"readable"?: boolean;
	"writable"?: boolean;
}

export interface ServerOptions {
	"allowHalfOpen"?: boolean;
	"pauseOnConnect"?: boolean;
}

export interface ListenOptions {
	"port"?: number;
	"host"?: string;
	"backlog"?: number;
}

/**
 * Virtual Socket implementation
 */
export class Socket extends Duplex {
	public localAddress = "127.0.0.1";
	public localPort = 0;
	public remoteAddress?: string;
	public remotePort?: number;
	public remoteFamily?: string;
	public connecting = false;
	public readyState = "closed";

	private _connected = false;
	private readonly _localAddress = "127.0.0.1";
	private readonly _localPort = 0;

	public constructor(options?: SocketOptions) {
		super();
	}

	public connect(
		portOrOptions: number | { "port": number; "host"?: string },
		hostOrCallback?: string | (() => void),
		callback?: () => void
	): this {
		let port: number;
		let host = "127.0.0.1";
		let cb: (() => void) | undefined;

		if (typeof portOrOptions === "number") {
			port = portOrOptions;
			if (typeof hostOrCallback === "string") {
				host = hostOrCallback;
				cb = callback;
			} else {
				cb = hostOrCallback;
			}
		} else {
			({ port } = portOrOptions);
			host = portOrOptions.host || "127.0.0.1";
			cb = typeof hostOrCallback === "function"
				? hostOrCallback
				: callback;
		}

		this.connecting = true;
		this.remoteAddress = host;
		this.remotePort = port;
		this.remoteFamily = "IPv4";
		this.readyState = "opening";

    // Simulate async connection
		queueMicrotask(() => {
			this._connected = true;
			this.connecting = false;
			this.readyState = "open";
			this.emit("connect");
			if (cb) {
				cb();
			}
		});

		return this;
	}

	public address(): AddressInfo | null {
		if (!this._connected) {
			return null;
		}

		return {
			"address": this._localAddress,
			"family": "IPv4",
			"port": this._localPort
		};
	}

	public override setEncoding(encoding: BufferEncoding): this {
		return this;
	}

	public setTimeout(timeout: number, callback?: () => void): this {
		if (callback) {
			this.once("timeout", callback);
		}

		return this;
	}

	public setNoDelay(noDelay?: boolean): this {
		return this;
	}

	public setKeepAlive(enable?: boolean, initialDelay?: number): this {
		return this;
	}

	public ref(): this {
		return this;
	}

	public unref(): this {
		return this;
	}

	// (what the other end sends is pushed as it comes, by _receiveData)
	public override _read(): void {
		// (nothing to ask for)
	}

	// (nothing is at the other end to hear what's written, so it's dropped)
	public override _write(chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
		callback();
	}

	public override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
		this._connected = false;
		this.readyState = "closed";
		callback(error);
	}

  // Internal: simulate receiving data from remote
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _receiveData(data: Buffer | string): void {
		const buffer = typeof data === "string"
			? Buffer.from(data)
			: data;

		this.push(buffer);
	}

  // Internal: signal end of remote data
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _receiveEnd(): void {
		this.push(null);
	}
}

// The ports a server here listens on, so a second server on one fails as Node's does, with EADDRINUSE: debug-mcp's relay
// takes its port only when no other debug-mcp holds it.
const listened = new Set<number>();

/**
 * Virtual Server implementation
 */
export class Server extends EventEmitter {
	public listening = false;
	public maxConnections?: number;

	private _listening = false;
	private _address: AddressInfo | null = null;
	private readonly _connections = new Set<Socket>();

	public constructor(
		optionsOrConnectionListener?: ServerOptions | ((socket: Socket) => void),
		connectionListener?: (socket: Socket) => void
	) {
		super();

		let listener: ((socket: Socket) => void) | undefined;

		if (typeof optionsOrConnectionListener === "function") {
			listener = optionsOrConnectionListener;
		} else {
			listener = connectionListener;
		}

		if (listener) {
			this.on("connection", listener as EventListener);
		}
	}

	public listen(
		portOrOptions?: number | ListenOptions,
		hostOrCallback?: string | number | (() => void),
		backlogOrCallback?: number | (() => void),
		callback?: () => void
	): this {
		let port = 0;
		let host = "0.0.0.0";
		let cb: (() => void) | undefined;

		if (typeof portOrOptions === "number") {
			port = portOrOptions;

			if (typeof hostOrCallback === "string") {
				host = hostOrCallback;
				if (typeof backlogOrCallback === "function") {
					cb = backlogOrCallback;
				} else {
					cb = callback;
				}
			} else if (typeof hostOrCallback === "function") {
				cb = hostOrCallback;
			} else if (typeof hostOrCallback === "number") {
        // backlog
				cb = typeof backlogOrCallback === "function"
					? backlogOrCallback
					: callback;
			} else if (typeof backlogOrCallback === "function") {
        // hostOrCallback is undefined, check if callback is in third position
				cb = backlogOrCallback;
			} else if (typeof callback === "function") {
				cb = callback;
			}
		} else if (portOrOptions) {
			port = portOrOptions.port || 0;
			host = portOrOptions.host || "0.0.0.0";
			cb = typeof hostOrCallback === "function"
				? hostOrCallback
				: callback;
		}

		// (port 0 is one nothing here listens on)
		if (port === 0) {
			do {
				port = 3000 + Math.floor(Math.random() * 1000);
			} while (listened.has(port));
		}

		if (listened.has(port)) {
			const taken = Object.assign(new Error(`listen EADDRINUSE: address already in use ${host}:${String(port)}`), {
				"code": "EADDRINUSE",
				"syscall": "listen",
				"address": host,
				"port": port
			});

			queueMicrotask(() => {
				this.emit("error", taken);
			});

			return this;
		}

		listened.add(port);
		this._address = {
			"address": host,
			"family": "IPv4",
			"port": port
		};

		this._listening = true;
		this.listening = true;

		queueMicrotask(() => {
			this.emit("listening");
			if (cb) {
				cb();
			}
		});

		return this;
	}

	public address(): AddressInfo | null {
		return this._address;
	}

	public close(callback?: (err?: Error) => void): this {
		if (this._listening) {
			listened.delete(this._address.port);
		}

		this._listening = false;
		this.listening = false;

    // Close all connections
		for (const socket of this._connections) {
			socket.destroy();
		}

		this._connections.clear();

		queueMicrotask(() => {
			this.emit("close");
			if (callback) {
				callback();
			}
		});

		return this;
	}

	public getConnections(callback: (err: Error | null, count: number) => void): void {
		callback(null, this._connections.size);
	}

	public ref(): this {
		return this;
	}

	public unref(): this {
		return this;
	}

  // Internal: handle incoming connection
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _handleConnection(socket: Socket): void {
		if (!this._listening) {
			socket.destroy();

			return;
		}

		this._connections.add(socket);

		socket.on("close", () => {
			this._connections.delete(socket);
		});

		this.emit("connection", socket);
	}
}

export function createServer(
	optionsOrConnectionListener?: ServerOptions | ((socket: Socket) => void),
	connectionListener?: (socket: Socket) => void
): Server {
	return new Server(optionsOrConnectionListener, connectionListener);
}

export function createConnection(
	portOrOptions: number | { "port": number; "host"?: string },
	hostOrCallback?: string | (() => void),
	callback?: () => void
): Socket {
	const socket = new Socket();

	return socket.connect(portOrOptions, hostOrCallback, callback);
}

export const connect = createConnection;

export function isIP(input: string): number {
  // Simple IPv4 check
	if (/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(input)) {
		return 4;
	}

  // Simple IPv6 check
	if (/^(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}$/iu.test(input)) {
		return 6;
	}

	return 0;
}

export function isIPv4(input: string): boolean {
	return isIP(input) === 4;
}

export function isIPv6(input: string): boolean {
	return isIP(input) === 6;
}

// Node's defaults for connecting to a host with both IPv4 and IPv6 addresses, which playwright-core reads as it loads.
export function getDefaultAutoSelectFamily(): boolean {
	return true;
}

export function getDefaultAutoSelectFamilyAttemptTimeout(): number {
	return 250;
}

export default {
	"getDefaultAutoSelectFamily": getDefaultAutoSelectFamily,
	"getDefaultAutoSelectFamilyAttemptTimeout": getDefaultAutoSelectFamilyAttemptTimeout,
	"Socket": Socket,
	"Server": Server,
	"createServer": createServer,
	"createConnection": createConnection,
	"connect": connect,
	"isIP": isIP,
	"isIPv4": isIPv4,
	"isIPv6": isIPv6
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A port a server here holds can't be listened on again until it's let go, as Node's can't.
	const first = createServer();

	await new Promise<void>(function(resolve) {
		first.listen(0, resolve);
	});

	const { port } = first.address();
	const second = createServer();
	const refused = await new Promise<{ "code"?: string }>(function(resolve) {
		second.once("error", resolve);
		second.listen(port);
	});

	assert.equal(refused.code, "EADDRINUSE");
	await new Promise<void>(function(resolve) {
		first.close(function() {
			resolve();
		});
	});
	await new Promise<void>(function(resolve) {
		second.listen(port, resolve);
	});
	assert.equal(second.address().port, port);
	second.close();
}
