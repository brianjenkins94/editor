/**
 * Node.js net module shim
 * Basic Socket and Server classes for virtual networking
 */

import type { EventListener } from "./process";
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import { isEntry } from "@brianjenkins94/util/env";
import { keep, letGo } from "./alive";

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
	"path"?: string;
	"host"?: string;
	"backlog"?: number;
}

// (what a name and an address of this machine's are, where a server here listens)
const LOCAL = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "::"]);

interface Connecting { "port"?: number | string; "host"?: string; "path"?: string; "allowHalfOpen"?: boolean }

// A socket to a server this run listens on, the other end a socket of the server's: what's written to one is read from
// the other. A page can open none to another machine, nor to another run's, so there the connection is refused, saying so.
export class Socket extends Duplex {
	public localAddress = "127.0.0.1";
	public localPort = 0;
	public remoteAddress?: string;
	public remotePort?: number;
	public remoteFamily?: string;
	public connecting = false;
	public readyState = "closed";
	public bytesRead = 0;
	public bytesWritten = 0;

	private peer: Socket | undefined;
	private unrefed = false;

	public constructor(options?: SocketOptions) {
		super({ "allowHalfOpen": options?.allowHalfOpen ?? false });
	}

	public connect(
		portOrOptions: number | string | Connecting,
		hostOrCallback?: string | (() => void),
		callback?: () => void
	): this {
		const { port, host = "localhost", path } = typeof portOrOptions === "object"
			? portOrOptions
			: {
					"port": portOrOptions,
					"host": typeof hostOrCallback === "string"
						? hostOrCallback
						: undefined,
					"path": undefined
				};
		const connected = typeof hostOrCallback === "function"
			? hostOrCallback
			: callback;

		if (connected !== undefined) {
			this.once("connect", connected);
		}

		this.connecting = true;
		this.readyState = "opening";
		this.keptGoing();
		setTimeout(() => {
			if (this.destroyed) {
				return;
			}

			const server = path === undefined && !LOCAL.has(host)
				? undefined
				: listened.get(path ?? Number(port));

			this.connecting = false;

			if (server === undefined) {
				this.destroy(unreached(host, path ?? Number(port)));

				return;
			}

			const other = new Socket();

			this.opened(other, Number(port));
			other.opened(this, this.localPort);
			server._handleConnection(other);
			this.emit("connect");
			this.emit("ready");
		}, 0);

		return this;
	}

	public address(): AddressInfo | Record<string, never> {
		return this.readyState === "open"
			? { "address": this.localAddress, "family": "IPv4", "port": this.localPort }
			: {};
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
		this.unrefed = false;

		if (this.connecting || this.readyState === "open") {
			this.keptGoing();
		}

		return this;
	}

	public unref(): this {
		this.unrefed = true;
		letGo(this);

		return this;
	}

	public destroySoon(): void {
		this.end(() => {
			this.destroy();
		});
	}

	// (what the other end sends is pushed as it comes, by _receiveData)
	public override _read(): void {
		// (nothing to ask for)
	}

	// (what's written before it's connected waits until it is; with nothing at the other end to hear it, it's dropped)
	public override _write(chunk: Uint8Array, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
		if (this.connecting) {
			this.once("connect", () => {
				this._write(chunk, encoding, callback);
			});

			return;
		}

		this.bytesWritten += chunk.length;
		this.peer?._receiveData(Buffer.from(chunk));
		queueMicrotask(callback);
	}

	public override _final(callback: (error?: Error | null) => void): void {
		if (this.connecting) {
			this.once("connect", () => {
				this._final(callback);
			});

			return;
		}

		this.peer?._receiveEnd();
		callback();
	}

	public override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
		const { peer } = this;

		this.connecting = false;
		this.readyState = "closed";
		this.peer = undefined;
		letGo(this);

		if (peer !== undefined && !peer.destroyed && !peer.readableEnded) {
			peer._receiveEnd();
		}

		callback(error);
	}

	// (to `peer`, which came from or went to `port`)
	private opened(peer: Socket, port: number): void {
		this.peer = peer;
		this.readyState = "open";
		this.remoteAddress = "127.0.0.1";
		this.remoteFamily = "IPv4";
		this.remotePort = port;
		this.localPort ||= 49_152 + Math.floor(Math.random() * 16_384);
		this.keptGoing();
	}

	private keptGoing(): void {
		if (!this.unrefed) {
			keep(this);
		}
	}

  // Internal: simulate receiving data from remote
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _receiveData(data: Buffer | string): void {
		const buffer = typeof data === "string"
			? Buffer.from(data)
			: data;

		if (!this.readableEnded && !this.destroyed) {
			this.bytesRead += buffer.length;
			this.push(buffer);
		}
	}

  // Internal: signal end of remote data
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _receiveEnd(): void {
		if (!this.readableEnded && !this.destroyed) {
			this.push(null);
		}
	}
}

// The servers here, by the port or path each listens on, so a second on one fails as Node's does, with EADDRINUSE:
// debug-mcp's relay takes its port only when no other debug-mcp holds it.
const listened = new Map<number | string, Server>();

// Why a socket can't be connected, as Node says it, or, to another machine, that a page can't.
function unreached(host: string, at: number | string): Error {
	const [code, errno] = typeof at === "string"
		? ["ENOENT", -2]
		: LOCAL.has(host)
			? ["ECONNREFUSED", -111]
			: ["ENETUNREACH", -101];
	const address = host === "localhost"
		? "127.0.0.1"
		: host;

	return Object.assign(new Error(typeof at === "string"
		? `connect ${code} ${at}`
		: `connect ${code} ${address}:${String(at)}${code === "ENETUNREACH"
			? " (the editor runs in a page, which can't open a TCP socket to another machine)"
			: ""}`), {
		"code": code,
		"errno": errno,
		"syscall": "connect",
		...typeof at === "string"
			? { "address": at }
			: { "address": address, "port": at }
	});
}

/**
 * Virtual Server implementation
 */
export class Server extends EventEmitter {
	public listening = false;
	public maxConnections?: number;

	private _listening = false;
	private _address: AddressInfo | string | null = null;
	private unrefed = false;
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
		portOrOptions?: number | string | ListenOptions | (() => void),
		hostOrCallback?: string | number | (() => void),
		backlogOrCallback?: number | (() => void),
		callback?: () => void
	): this {
		let port = 0;
		let host = "0.0.0.0";
		let path: string | undefined;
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
		} else if (typeof portOrOptions === "string") {
			path = portOrOptions;
			cb = typeof hostOrCallback === "function"
				? hostOrCallback
				: callback;
		} else if (typeof portOrOptions === "function") {
			cb = portOrOptions;
		} else if (portOrOptions) {
			({ path } = portOrOptions);
			port = Number(portOrOptions.port || 0);
			host = portOrOptions.host || "0.0.0.0";
			cb = typeof hostOrCallback === "function"
				? hostOrCallback
				: callback;
		}

		// (port 0 is one nothing here listens on)
		if (path === undefined && port === 0) {
			do {
				port = 3000 + Math.floor(Math.random() * 1000);
			} while (listened.has(port));
		}

		if (listened.has(path ?? port)) {
			const taken = Object.assign(new Error(`listen EADDRINUSE: address already in use ${path ?? `${host}:${String(port)}`}`), {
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

		listened.set(path ?? port, this);
		this._address = path ?? {
			"address": host,
			"family": "IPv4",
			"port": port
		};

		this._listening = true;
		this.listening = true;

		if (!this.unrefed) {
			keep(this);
		}

		queueMicrotask(() => {
			this.emit("listening");
			if (cb) {
				cb();
			}
		});

		return this;
	}

	public address(): AddressInfo | null {
		return this._address as AddressInfo | null;
	}

	public close(callback?: (err?: Error) => void): this {
		if (this._listening) {
			listened.delete(typeof this._address === "string"
				? this._address
				: this._address.port);
			letGo(this);
		}

		this._listening = false;
		this.listening = false;

		if (callback) {
			this.once("close", callback);
		}

		// (it's closed once each of its connections is, as Node's, which end on their own)
		this.closeIfDone();

		return this;
	}

	private closeIfDone(): void {
		if (!this._listening && this._connections.size === 0) {
			queueMicrotask(() => {
				this.emit("close");
			});
		}
	}

	public getConnections(callback: (err: Error | null, count: number) => void): void {
		callback(null, this._connections.size);
	}

	public ref(): this {
		this.unrefed = false;

		if (this._listening) {
			keep(this);
		}

		return this;
	}

	public unref(): this {
		this.unrefed = true;
		letGo(this);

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
			this.closeIfDone();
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
	portOrOptions: number | string | Connecting,
	hostOrCallback?: string | (() => void),
	callback?: () => void
): Socket {
	const socket = new Socket(typeof portOrOptions === "object"
		? portOrOptions
		: undefined);

	return socket.connect(portOrOptions, hostOrCallback, callback);
}

export const connect = createConnection;

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/u;

// (an IPv6 address is what a URL takes as one, with the zone Node lets it have after it)
export function isIP(input: string): number {
	if (IPV4.test(input)) {
		return 4;
	}

	return /^[\d.:a-f]+(?:%[\w.:-]+)?$/iu.test(input) && URL.canParse(`http://[${input.split("%")[0]}]`)
		? 6
		: 0;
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

	const node = await import("node:net");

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

	// A socket to a server here, by its port or its path, is one of its connections: each reads what the other writes, ends
	// as the other does, and the server closes once its connections have. One nothing listens on is refused. Node's the same.
	async function said({ connect, createServer }: { "connect": typeof createConnection; "createServer": typeof node.createServer }, pipe: string): Promise<unknown[]> {
		const seen: unknown[] = [];
		const server = createServer(function(socket) {
			socket.setEncoding("utf8");
			socket.on("data", function(text) {
				socket.end("echo " + String(text));
			});
		});

		for (const at of [0, pipe]) {
			await new Promise<void>(function(resolve) {
				server.listen(at, resolve);
			});

			const client = connect(typeof at === "string"
				? { "path": at }
				: { "port": (server.address() as AddressInfo).port });

			client.write("hi");

			let got = "";

			for await (const chunk of client) {
				got += String(chunk);
			}

			seen.push(got);
			await new Promise(function(resolve) {
				server.close(resolve);
			});
			seen.push(server.listening);
		}

		seen.push(await new Promise(function(resolve) {
			connect(1, "127.0.0.1").on("error", function(error: NodeJS.ErrnoException & { "port"?: number }) {
				resolve([error.code, error.syscall, error.message, error.port]);
			});
		}));

		return seen;
	}

	const pipe = process.platform === "win32"
		? `\\\\.\\pipe\\almostnode-${String(process.pid)}`
		: `/tmp/almostnode-${String(process.pid)}.sock`;

	assert.deepEqual(await said({ "connect": createConnection, "createServer": createServer as never }, pipe), await said(node as never, pipe));

	// An address is told from a name as Node tells it, as Vite's check of a request's host does.
	for (const input of [
		"127.0.0.1",
		"256.0.0.1",
		"1.2.3",
		"1.2.3.4.",
		"01.2.3.4",
		"::1",
		"fe80::1%eth0",
		"::ffff:1.2.3.4",
		"1::2::3",
		"12345::",
		"localhost",
		"a.b",
		""
	]) {
		assert.equal(isIP(input), node.isIP(input), input);
	}
}
