/**
 * Node.js http module shim
 * Provides IncomingMessage, ServerResponse, and Server for virtual HTTP handling
 */

import type { AddressInfo } from "./net";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { isEntry } from "@brianjenkins94/util/env";
import { Server as NetServer, Socket } from "./net";

// Save the browser's native WebSocket at module load time, BEFORE any CLI bundle
// can overwrite it (e.g. Convex CLI does `globalThis.WebSocket = bundledWs`).
// This ensures our WebSocket bridge always uses the real browser implementation.
// Only capture in a real browser — Node.js 21+ has native WebSocket but it connects
// to real servers, which isn't what the shim needs.
const _isBrowser = typeof window !== "undefined" && typeof window.document !== "undefined";
const _BrowserWebSocket: typeof globalThis.WebSocket | null =
	_isBrowser && typeof globalThis.WebSocket === "function"
		? globalThis.WebSocket
		: null;

export type RequestListener = (req: IncomingMessage, res: ServerResponse) => void;

export interface RequestOptions {
	"method"?: string;
	"path"?: string;
	"headers"?: Record<string, string | string[]>;
	"hostname"?: string;
	"host"?: string;
	"port"?: number;
}

/**
 * Incoming HTTP request (Node.js compatible)
 */
export class IncomingMessage extends Readable {
	public httpVersion = "1.1";
	public httpVersionMajor = 1;
	public httpVersionMinor = 1;
	public complete = false;
	public headers: Record<string, string | string[] | undefined> = {};
	public rawHeaders: string[] = [];
	public trailers: Record<string, string | undefined> = {};
	public rawTrailers: string[] = [];
	public method?: string;
	public url?: string;
	public statusCode?: number;
	public statusMessage?: string;
	public socket: Socket;

	private _body: Buffer | null = null;

	public constructor(socket?: Socket) {
		super();
		this.socket = socket || new Socket();
	}

	// (its body is pushed when it comes, by _setBody or the response that carries it)
	public override _read(): void {
		// (nothing to ask for)
	}

  // Internal: initialize from raw request
	public static fromRequest(
		method: string,
		url: string,
		headers: Record<string, string>,
		body?: Buffer | string
	): IncomingMessage {
		const msg = new IncomingMessage();

		// (a request a server here is sent comes from this machine, the run or a preview's page, so its socket's other end
		// is loopback's, as Node's is: debug-mcp's /mcp answers only such a request)
		msg.socket.remoteAddress = "127.0.0.1";
		msg.socket.remoteFamily = "IPv4";
		msg.method = method;
		msg.url = url;
		msg.headers = { ...headers };

    // Build raw headers
		for (const [key, value] of Object.entries(headers)) {
			msg.rawHeaders.push(key, value);
		}

		if (body) {
			msg._setBody(body);
		} else {
			msg.push(null);
			msg.complete = true;
		}

		return msg;
	}

	public setTimeout(msecs: number, callback?: () => void): this {
		if (callback) {
			this.once("timeout", callback);
		}

		return this;
	}

	public override destroy(error?: Error): this {
		super.destroy(error);

		return this;
	}

  // Internal: set body data
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _setBody(body: Buffer | string | null): void {
		if (body === null) {
			this._body = null;
		} else {
			this._body = typeof body === "string"
				? Buffer.from(body)
				: body;
		}

		if (this._body) {
			this.push(this._body);
		}

		this.push(null);
		this.complete = true;
	}
}

/**
 * Outgoing HTTP response (Node.js compatible)
 */
export class ServerResponse extends Writable {
	public statusCode = 200;
	public statusMessage = "OK";
	public headersSent = false;
	public finished = false;
	public sendDate = true;
	public socket: Socket | null;

	private readonly _headers = new Map<string, string | string[]>();
	private readonly _body: Uint8Array[] = [];
	private _resolve?: (response: ResponseData) => void;

	public constructor(req: IncomingMessage) {
		super();
		this.socket = req.socket;
	}

  // Internal: set resolver for async response handling
	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal, and it's public API.
	public _setResolver(resolve: (response: ResponseData) => void): void {
		this._resolve = resolve;
	}

	public setHeader(name: string, value: string | string[] | number): this {
		if (this.headersSent) {
			throw new Error("Cannot set headers after they are sent");
		}

		this._headers.set(name.toLowerCase(), Array.isArray(value)
			? value.map(String)
			: String(value));

		return this;
	}

	public appendHeader(name: string, value: string | string[]): this {
		const before = this.getHeader(name);

		return this.setHeader(name, before === undefined
			? value
			: [before, value].flat());
	}

	public getHeader(name: string): string | string[] | undefined {
		return this._headers.get(name.toLowerCase());
	}

	public getHeaders(): Record<string, string | string[]> {
		const headers: Record<string, string | string[]> = {};

		for (const [key, value] of this._headers) {
			headers[key] = value;
		}

		return headers;
	}

	public getHeaderNames(): string[] {
		return [
			...this._headers.keys()
		];
	}

	public hasHeader(name: string): boolean {
		return this._headers.has(name.toLowerCase());
	}

	public removeHeader(name: string): void {
		if (this.headersSent) {
			throw new Error("Cannot remove headers after they are sent");
		}

		this._headers.delete(name.toLowerCase());
	}

	public writeHead(
		statusCode: number,
		statusMessageOrHeaders?: string | Record<string, string | string[] | number>,
		headers?: Record<string, string | string[] | number>
	): this {
		this.statusCode = statusCode;

		if (typeof statusMessageOrHeaders === "string") {
			this.statusMessage = statusMessageOrHeaders;
			if (headers) {
				for (const [key, value] of Object.entries(headers)) {
					this.setHeader(key, value);
				}
			}
		} else if (statusMessageOrHeaders) {
			for (const [key, value] of Object.entries(statusMessageOrHeaders)) {
				this.setHeader(key, value);
			}
		}

		return this;
	}

	public override write(
		chunk: Uint8Array | string,
		encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
		this.headersSent = true;
		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this._body.push(buffer);

		const cb = typeof encodingOrCallback === "function"
			? encodingOrCallback
			: callback;

		if (cb) {
			queueMicrotask(() => {
				cb(null);
			});
		}

		return true;
	}

	public override end(
		chunkOrCallback?: Uint8Array | string | (() => void),
		encodingOrCallback?: BufferEncoding | (() => void),
		callback?: () => void
	): this {
		if (typeof chunkOrCallback === "function") {
			callback = chunkOrCallback;
		} else if (chunkOrCallback !== undefined) {
			this.write(chunkOrCallback);
		}

		if (typeof encodingOrCallback === "function") {
			callback = encodingOrCallback;
		}

		this.headersSent = true;
		this.finished = true;

    // Resolve with response data
		if (this._resolve) {
			const headers: Record<string, string> = {};

			for (const [key, value] of this._headers) {
				headers[key] = Array.isArray(value)
					? value.join(", ")
					: value;
			}

			this._resolve({
				"statusCode": this.statusCode,
				"statusMessage": this.statusMessage,
				"headers": headers,
				"cookies": [this._headers.get("set-cookie") ?? []].flat(),
				"body": Buffer.concat(this._body)
			});
		}

		queueMicrotask(() => {
			this.emit("finish");
			if (callback) {
				callback();
			}
		});

		return this;
	}
}

export interface ResponseData {
	"statusCode": number;
	"statusMessage": string;
	"headers": Record<string, string>;
	// (each Set-Cookie of its own, which can't be joined in one header)
	"cookies"?: string[];
	"body": Buffer;
}

/**
 * HTTP Server (Node.js compatible)
 */
export class Server extends EventEmitter {
	public listening = false;
	public maxHeadersCount: number | null = null;
	public timeout = 0;
	public keepAliveTimeout = 5000;
	public headersTimeout = 60000;
	public requestTimeout = 0;

	private readonly _netServer: NetServer;
	private readonly _requestListener?: RequestListener;

	public constructor(requestListener?: RequestListener) {
		super();
		this._requestListener = requestListener;
		// (the run lasts on the server by its own port's callbacks: setServerListenCallback)
		this._netServer = new NetServer().unref();

		this._netServer.on("listening", () => {
			this.listening = true;
			this.emit("listening");
		});

		this._netServer.on("close", () => {
			this.listening = false;
			this.emit("close");
		});

		this._netServer.on("error", (err) => {
			this.emit("error", err);
		});
	}

	public listen(
		portOrOptions?: number | { "port"?: number; "host"?: string },
		hostOrCallback?: string | (() => void),
		callback?: () => void
	): this {
		let port: number | undefined;
		let host: string | undefined;
		let cb: (() => void) | undefined;

		if (typeof portOrOptions === "number") {
			port = portOrOptions;
			if (typeof hostOrCallback === "string") {
				host = hostOrCallback;
				cb = callback;
			} else {
				cb = hostOrCallback;
			}
		} else if (portOrOptions) {
			({ port, host } = portOrOptions);
			cb = typeof hostOrCallback === "function"
				? hostOrCallback
				: callback;
		}

    // Wrap callback to register server after listening
		const originalCb = cb;

		cb = () => {
			const addr = this._netServer.address();

			if (addr) {
				_registerServer(addr.port, this);
			}

			if (originalCb) {
				originalCb();
			}
		};

		this._netServer.listen(port, host, cb);

		return this;
	}

	public close(callback?: (err?: Error) => void): this {
		const addr = this._netServer.address();

		if (addr) {
			_unregisterServer(addr.port);
		}

		this._netServer.close(callback);

		return this;
	}

	public address(): AddressInfo | null {
		return this._netServer.address();
	}

	// eslint-disable-next-line ts/class-methods-use-this -- A request reaches the server through handleRequest, which holds no connection open, so there's none to close.
	public closeAllConnections(): void {
		// (none to close)
	}

	// eslint-disable-next-line ts/class-methods-use-this -- As closeAllConnections.
	public closeIdleConnections(): void {
		// (none to close)
	}

	public setTimeout(msecs?: number, callback?: () => void): this {
		this.timeout = msecs || 0;
		if (callback) {
			this.on("timeout", callback);
		}

		return this;
	}

	public ref(): this {
		this._netServer.ref();

		return this;
	}

	public unref(): this {
		this._netServer.unref();

		return this;
	}

  /**
   * Handle an incoming request (used by server bridge)
   */
	public async handleRequest(
		method: string,
		url: string,
		headers: Record<string, string>,
		body?: Buffer | string
	): Promise<ResponseData> {
		return new Promise((resolve, reject) => {
			const req = IncomingMessage.fromRequest(method, url, headers, body);
			const res = new ServerResponse(req);

			res._setResolver(resolve);

      // Set timeout
			const timeoutId = this.timeout
				? setTimeout(() => {
						reject(new Error("Request timeout"));
					}, this.timeout)
				: null;

			res.on("finish", () => {
				if (timeoutId) {
					clearTimeout(timeoutId);
				}
			});

			try {
				this.emit("request", req, res);

				if (this._requestListener) {
					this._requestListener(req, res);
				}
			} catch (error) {
				if (timeoutId) {
					clearTimeout(timeoutId);
				}

				// eslint-disable-next-line ts/prefer-promise-reject-errors -- It passes on whatever the listener threw.
				reject(error);
			}
		});
	}
}

/**
 * Create an HTTP server
 */
export function createServer(requestListener?: RequestListener): Server {
	return new Server(requestListener);
}

/**
 * HTTP status codes
 */
export const STATUS_CODES: Record<number, string> = {
	"100": "Continue",
	"101": "Switching Protocols",
	"200": "OK",
	"201": "Created",
	"202": "Accepted",
	"204": "No Content",
	"301": "Moved Permanently",
	"302": "Found",
	"304": "Not Modified",
	"400": "Bad Request",
	"401": "Unauthorized",
	"403": "Forbidden",
	"404": "Not Found",
	"405": "Method Not Allowed",
	"408": "Request Timeout",
	"500": "Internal Server Error",
	"501": "Not Implemented",
	"502": "Bad Gateway",
	"503": "Service Unavailable"
};

/**
 * HTTP methods
 */
export const METHODS = [
	"GET",
	"POST",
	"PUT",
	"DELETE",
	"PATCH",
	"HEAD",
	"OPTIONS",
	"CONNECT",
	"TRACE"
];

async function responseToIncomingMessage(response: Response): Promise<IncomingMessage> {
	const msg = new IncomingMessage();

    // Set status
	msg.statusCode = response.status;
	msg.statusMessage = response.statusText || STATUS_CODES[response.status] || "";

    // Copy headers
	response.headers.forEach((value, key) => {
		msg.headers[key.toLowerCase()] = value;
		msg.rawHeaders.push(key, value);
	});

	const cookies = response.headers.getSetCookie();

	if (cookies.length > 0) {
		msg.headers["set-cookie"] = cookies;
	}

    // Read body and push to stream
	const body = await response.arrayBuffer();

	msg._setBody(Buffer.from(body));

	return msg;
}

// Build URL — Node.js supports both `hostname` and `host` (host may include port)
function requestUrl(options: RequestOptions, protocol: "http" | "https"): string {
	const scheme = protocol === "https"
		? "https:"
		: "http:";
	let hostname = options.hostname || "";
	let port = options.port
		? `:${options.port}`
		: "";

	if (!hostname && options.host) {
    // host can be "domain.com" or "domain.com:8080"
		const hostParts = options.host.split(":");

		[hostname] = hostParts;
		if (!port && hostParts[1]) {
			port = `:${hostParts[1]}`;
		}
	}

	if (!hostname) {
		hostname = "localhost";
	}

	const path = options.path || "/";

	return `${scheme}//${hostname}${port}${path}`;
}

function forwardWsFrame(nativeWs: globalThis.WebSocket, opcode: number, payload: Uint8Array): void {
	if (opcode === 0x08) {
		// (a browser's socket closes with these codes only)
		const code = payload.length >= 2
			? (payload[0] << 8) | payload[1]
			: undefined;

		if (code === 1000 || (code >= 3000 && code <= 4999)) {
			nativeWs.close(code, new TextDecoder().decode(payload.subarray(2)));
		} else {
			nativeWs.close();
		}
	} else if (opcode === 0x09) {
      // Ping — respond with pong (shouldn't happen from client but handle it)
		nativeWs.send(payload as Uint8Array<ArrayBuffer>);
	} else if (opcode === 0x0A) {
      // Pong — ignore
	} else if (opcode === 0x01) {
      // Text frame
		const text = new TextDecoder().decode(payload);

		nativeWs.send(text);
	} else if (opcode === 0x02) {
      // Binary frame
		nativeWs.send(payload as Uint8Array<ArrayBuffer>);
	}
}

// A socket ws can hold as a connection's: what ws writes to it goes to `written`, and what's pushed to it ws reads.
function upgradeSocket(written: (data: Uint8Array) => void): Socket {
	const socket = new Socket();

	socket._write = function(chunk: Uint8Array, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
		written(new Uint8Array(chunk));
		callback();
	};

	return socket;
}

/**
 * HTTP Client Request - makes real HTTP requests using fetch()
 */
// What a client request is sent with: the address it's for, and how. The editor's gate wraps it (D-45).
export type Send = (url: string, init: RequestInit) => Promise<Response>;

export class ClientRequest extends Writable {
	public method: string;
	public path: string;
	public headers: Record<string, string>;

	private readonly _options: RequestOptions;
	private readonly _protocol: "http" | "https";
	private readonly _bodyChunks: Uint8Array[] = [];
	private _aborted = false;
	private _timeout: number | null = null;
	private _timeoutId: ReturnType<typeof setTimeout> | null = null;
	private _requestEnded = false;
	private readonly _send: Send;
	private readonly _Sockets: typeof WebSocket | null;

	public constructor(options: RequestOptions, protocol: "http" | "https" = "http", send: Send = async (url, init) => fetch(url, init), Sockets: typeof WebSocket | null = _BrowserWebSocket) {
		super();
		this._Sockets = Sockets;
		this._options = options;
		this._protocol = protocol;
		this._send = send;
		this.method = options.method || "GET";
		this.path = options.path || "/";
		this.headers = {};

		if (options.headers) {
			for (const [key, value] of Object.entries(options.headers)) {
				this.headers[key.toLowerCase()] = Array.isArray(value)
					? value.join(", ")
					: value;
			}
		}
	}

	public setHeader(name: string, value: string): void {
		this.headers[name.toLowerCase()] = value;
	}

	public getHeader(name: string): string | undefined {
		return this.headers[name.toLowerCase()];
	}

	public removeHeader(name: string): void {
		delete this.headers[name.toLowerCase()];
	}

	public override write(
		chunk: Uint8Array | string,
		encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this._bodyChunks.push(buffer);

		const cb = typeof encodingOrCallback === "function"
			? encodingOrCallback
			: callback;

		if (cb) {
			queueMicrotask(() => {
				cb(null);
			});
		}

		return true;
	}

	public override end(
		dataOrCallback?: Uint8Array | string | (() => void),
		encodingOrCallback?: BufferEncoding | (() => void),
		callback?: () => void
	): this {
		if (this._requestEnded) {
			return this;
		}

		this._requestEnded = true;

    // Handle overloaded arguments
		let finalCallback = callback;

		if (typeof dataOrCallback === "function") {
			finalCallback = dataOrCallback;
		} else if (dataOrCallback !== undefined) {
			this.write(dataOrCallback);
		}

		if (typeof encodingOrCallback === "function") {
			finalCallback = encodingOrCallback;
		}

    // Perform the actual request
		this.performRequest().then(() => {
			if (finalCallback) {
				finalCallback();
			}
		}).catch((error: unknown) => {
			this.emit("error", error);
		});

		return this;
	}

	public abort(): void {
		this._aborted = true;
		if (this._timeoutId) {
			clearTimeout(this._timeoutId);
		}

		this.emit("abort");
	}

	public setTimeout(ms: number, callback?: () => void): this {
		this._timeout = ms;
		if (callback) {
			this.once("timeout", callback);
		}

		return this;
	}

	private async performRequest(): Promise<void> {
		if (this._aborted) {
			return;
		}

		try {
			const url = requestUrl(this._options, this._protocol);

      // WebSocket upgrade requests can't use fetch() — browsers strip
      // Connection/Upgrade headers. Bridge to the browser's native WebSocket.
			if (this.headers["upgrade"]?.toLowerCase() === "websocket") {
				this.handleWebSocketUpgrade(url);

				return;
			}

      // Build fetch options
			const fetchOptions: RequestInit = {
				"method": this.method,
				"headers": this.headers
			};

      // Add body if we have one (not for GET/HEAD)
			if (this._bodyChunks.length > 0 && this.method !== "GET" && this.method !== "HEAD") {
				fetchOptions.body = Buffer.concat(this._bodyChunks);
			}

      // Set up timeout with AbortController
			const controller = new AbortController();

			fetchOptions.signal = controller.signal;

			if (this._timeout) {
				this._timeoutId = setTimeout(() => {
					controller.abort();
					this.emit("timeout");
				}, this._timeout);
			}

      // Make the request
			const response = await this._send(url, fetchOptions);

      // Clear timeout
			if (this._timeoutId) {
				clearTimeout(this._timeoutId);
				this._timeoutId = null;
			}

			if (this._aborted) {
				return;
			}

      // Convert response to IncomingMessage
			const incomingMessage = await responseToIncomingMessage(response);

      // Emit response event
			this.emit("response", incomingMessage);
		} catch (error) {
			if (this._timeoutId) {
				clearTimeout(this._timeoutId);
			}

			if (this._aborted) {
				return;
			}

      // Wrap abort errors
			if (error instanceof Error && error.name === "AbortError") {
        // Already emitted timeout event
				return;
			}

			this.emit("error", error);
		}
	}

  /**
   * Bridge a WebSocket upgrade request to the browser's native WebSocket.
   *
   * The bundled ws library (inside the Convex CLI) creates WebSocket connections
   * via http.request() with Upgrade headers. It expects frame-level I/O on the
   * socket from the 'upgrade' event. This method bridges between:
   *   - ws library ↔ frame-level I/O on a mock Socket
   *   - browser native WebSocket ↔ message-level I/O
   */
	private handleWebSocketUpgrade(url: string): void {
    // Convert http(s):// to ws(s)://
		const wsUrl = url.replace(/^https:/u, "wss:").replace(/^http:/u, "ws:");

    // Get Sec-WebSocket-Key from request headers (sent by ws library)
		const wsKey = this.headers["sec-websocket-key"] || "";

		const NativeWS = this._Sockets;

		if (!NativeWS) {
      // No native WebSocket (test env / Node.js) — emit TypeError like fetch would
			setTimeout(() => {
				this.emit("error", new TypeError("Failed to fetch"));
			}, 0);

			return;
		}

    // Compute Sec-WebSocket-Accept using the same hash as the ws library.
    // The ws library (bundled in the Convex CLI) uses require("crypto") which
    // resolves to our crypto shim's createHash (syncHash). We must use the same
    // GUID as the bundled ws@8.18.0 (which differs from the standard RFC 6455 GUID).
		const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
		const acceptValue = createHash("sha1")
			.update(wsKey + GUID)
			.digest("base64");

		let nativeWs: globalThis.WebSocket;
		let opened = false;

		try {
			nativeWs = new NativeWS(wsUrl, (this.headers["sec-websocket-protocol"] ?? "").split(",").map((each) => each.trim()).filter((each) => each !== ""));
			nativeWs.binaryType = "arraybuffer";
		} catch (error) {
			setTimeout(() => {
				this.emit("error", error instanceof Error
					? error
					: new Error(String(error)));
			}, 0);

			return;
		}

		// Buffer for partial frame writes from ws library
		let writeBuffer = new Uint8Array(0);

		const socket = upgradeSocket(function(data) {
			// Append to write buffer
			const newBuf = new Uint8Array(writeBuffer.length + data.length);

			newBuf.set(writeBuffer, 0);
			newBuf.set(data, writeBuffer.length);
			writeBuffer = newBuf;

      // Parse and forward complete frames
			while (writeBuffer.length >= 2) {
				const parsed = _parseWsFrame(writeBuffer);

				if (!parsed) {
					break; // incomplete frame — wait for more data
				}

				const { opcode, payload, totalLength } = parsed;

				writeBuffer = writeBuffer.slice(totalLength);

				if (nativeWs.readyState === 1) {
					forwardWsFrame(nativeWs, opcode, payload);
				}
			}
		});

		nativeWs.onopen = () => {
			opened = true;

      // Create HTTP 101 response
			const response = new IncomingMessage(socket);

			response.statusCode = 101;
			response.statusMessage = "Switching Protocols";
			response.headers = {
				"upgrade": "websocket",
				"connection": "Upgrade",
				"sec-websocket-accept": acceptValue,
				...nativeWs.protocol === ""
					? {}
					: { "sec-websocket-protocol": nativeWs.protocol }
			};
      // Mark as complete so ws library doesn't wait for body
			response.complete = true;
			response.push(null);

      // Emit upgrade event — ws library listens for this
			this.emit("upgrade", response, socket, Buffer.alloc(0));
		};

		nativeWs.onmessage = (event: MessageEvent) => {
      // Create unmasked WebSocket frame and push to mock socket
			let payload: Uint8Array;
			let opcode: number;

			if (typeof event.data === "string") {
				payload = new TextEncoder().encode(event.data);
				opcode = 0x01; // text
			} else if (event.data instanceof ArrayBuffer) {
				payload = new Uint8Array(event.data);
				opcode = 0x02; // binary
			} else {
				return;
			}

			const frame = _createWsFrame(opcode, payload, false); // unmasked (server → client)

			socket._receiveData(Buffer.from(frame));
		};

		nativeWs.onclose = (event: CloseEvent) => {
			if (!opened) {
				return;
			}

			// (1005 says no code came, and 1006 that no close did, only the connection's end)
			const { code, reason = "" } = event;

			if (code !== 1006) {
				socket._receiveData(Buffer.from(_createWsFrame(0x08, code === undefined || code === 1005
					? new Uint8Array(0)
					: Uint8Array.from([code >> 8, code & 0xFF, ...new TextEncoder().encode(reason)]), false)));
			}

			setTimeout(() => {
				socket.destroy();
			}, 10);
		};

		// (before it's open nobody has the socket, and what failed is the request, as Node has it; a browser doesn't say why)
		nativeWs.onerror = () => {
			(opened
				? socket
				: this).emit("error", new Error(`Unable to connect to ${wsUrl}.`));
			socket.destroy();
		};

    // Clean up native WS when socket is destroyed
		const origDestroy = socket.destroy.bind(socket);

		socket.destroy = (error?: Error): Socket => {
			if (nativeWs.readyState <= 1) {
				nativeWs.close();
			}

			return origDestroy(error);
		};
	}
}

/**
 * Helper to parse URL/options arguments for request()
 */
function parseRequestArgs(
	urlOrOptions: string | URL | RequestOptions,
	optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
	callback?: (res: IncomingMessage) => void
): { "options": RequestOptions; "callback"?: (res: IncomingMessage) => void } {
	let options: RequestOptions;
	let cb = callback;

	if (typeof urlOrOptions === "string" || urlOrOptions instanceof URL) {
		const parsed = new URL(urlOrOptions.toString());

		options = {
			"hostname": parsed.hostname,
			"port": parsed.port
				? parseInt(parsed.port)
				: undefined,
			"path": parsed.pathname + parsed.search,
			"method": "GET"
		};
		if (typeof optionsOrCallback === "function") {
			cb = optionsOrCallback;
		} else if (optionsOrCallback) {
			options = {
				...options,
				...optionsOrCallback
			};
		}
	} else {
		options = urlOrOptions;
		if (typeof optionsOrCallback === "function") {
			cb = optionsOrCallback;
		}
	}

	return { "options": options, "callback": cb };
}

/**
 * Create an HTTP client request
 */
export function request(
	urlOrOptions: string | URL | RequestOptions,
	optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
	callback?: (res: IncomingMessage) => void
): ClientRequest {
	const { options, "callback": cb } = parseRequestArgs(urlOrOptions, optionsOrCallback, callback);
	const req = new ClientRequest(options, "http");

	if (cb) {
		req.once("response", cb);
	}

	return req;
}

/**
 * Make an HTTP GET request
 */
export function get(
	urlOrOptions: string | URL | RequestOptions,
	optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
	callback?: (res: IncomingMessage) => void
): ClientRequest {
	const { options, "callback": cb } = parseRequestArgs(urlOrOptions, optionsOrCallback, callback);
	const req = new ClientRequest({ ...options, "method": "GET" }, "http");

	if (cb) {
		req.once("response", cb);
	}

	req.end();

	return req;
}

// A module's request and get, sending with `send` and upgrading to one of `Sockets` (ws's client asks so): the editor's
// gated ones, for what a program or a package asks.
export function clientWith(send: Send, protocol: "http" | "https", Sockets?: typeof WebSocket): { "request": typeof request; "get": typeof get } {
	function made(urlOrOptions: string | URL | RequestOptions, optionsOrCallback: RequestOptions | ((res: IncomingMessage) => void) | undefined, callback: ((res: IncomingMessage) => void) | undefined, method?: string): ClientRequest {
		const { options, "callback": cb } = parseRequestArgs(urlOrOptions, optionsOrCallback, callback);
		const req = new ClientRequest(method === undefined
			? options
			: { ...options, "method": method }, protocol, send, Sockets);

		if (cb) {
			req.once("response", cb);
		}

		return req;
	}

	return {
		"request": (urlOrOptions, optionsOrCallback?, callback?) => made(urlOrOptions, optionsOrCallback, callback),
		"get": function(urlOrOptions, optionsOrCallback?, callback?) {
			const req = made(urlOrOptions, optionsOrCallback, callback, "GET");

			req.end();

			return req;
		}
	};
}

/**
 * Internal: create client request with specified protocol
 * Used by https module
 */
export function _createClientRequest(
	urlOrOptions: string | URL | RequestOptions,
	optionsOrCallback: RequestOptions | ((res: IncomingMessage) => void) | undefined,
	callback: ((res: IncomingMessage) => void) | undefined,
	protocol: "http" | "https"
): ClientRequest {
	const { options, "callback": cb } = parseRequestArgs(urlOrOptions, optionsOrCallback, callback);
	const req = new ClientRequest(options, protocol);

	if (cb) {
		req.once("response", cb);
	}

	return req;
}

/**
 * Server registry for tracking listening servers
 * Used by server bridge to route requests
 */
export type ServerRegistryCallback = (port: number, server: Server) => void;

const serverRegistry = new Map<number, Server>();
// The ports a server here had and let go: nothing listens there now, so a connection to one is refused, as Node's is.
const freed = new Set<number>();
let onServerListenCallback: ServerRegistryCallback | null = null;
let onServerCloseCallback: ((port: number) => void) | null = null;

export function _registerServer(port: number, server: Server): void {
	serverRegistry.set(port, server);
	freed.delete(port);
	if (onServerListenCallback) {
		onServerListenCallback(port, server);
	}
}

export function _unregisterServer(port: number): void {
	if (serverRegistry.delete(port)) {
		freed.add(port);
	}

	if (onServerCloseCallback) {
		onServerCloseCallback(port);
	}
}

export function getServer(port: number): Server | undefined {
	return serverRegistry.get(port);
}

export function getAllServers(): Map<number, Server> {
	return new Map(serverRegistry);
}

// (statuses whose Response can't have a body)
const NO_BODY = new Set([101, 204, 205, 304]);

// The URL's port, if it's localhost's.
function localPort(url: URL): number | undefined {
	return /^(?:localhost|127\.0\.0\.1|\[::1\])$/u.test(url.hostname)
		? Number(url.port === ""
				? "80"
				: url.port)
		: undefined;
}

// A fetch that a server listening here at localhost answers, as Node's loopback reaches it, that's refused at a port one
// here let go, and that gives the rest to `elsewhere`.
export function loopback(elsewhere: typeof fetch): typeof fetch {
	return async function(input, init) {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const port = localPort(url);
		const server = serverRegistry.get(port);

		if (freed.has(port)) {
			throw new TypeError("fetch failed", {
				"cause": Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${String(port)}`), {
					"code": "ECONNREFUSED",
					"syscall": "connect",
					"address": "127.0.0.1",
					"port": port
				})
			});
		}

		if (server === undefined) {
			return elsewhere(request);
		}

		const body = request.body === null
			? undefined
			: Buffer.from(await request.arrayBuffer());
		// (with the Host Node's fetch always sends, which debug-mcp's /mcp checks names this machine)
		const answer = await server.handleRequest(request.method, url.pathname + url.search, {
			"host": url.host,
			...Object.fromEntries(request.headers)
		}, body);

		const { cookies = [] } = answer;

		return new Response(NO_BODY.has(answer.statusCode)
			? null
			: new Uint8Array(answer.body), {
			"status": answer.statusCode,
			"statusText": answer.statusMessage,
			"headers": [
				...Object.entries(answer.headers).filter(([name]) => cookies.length === 0 || name.toLowerCase() !== "set-cookie"),
				...cookies.map((cookie): [string, string] => ["set-cookie", cookie])
			]
		});
	};
}

// A WebSocket that a server listening here at localhost answers through its `upgrade` event, as Node's loopback reaches
// it, that's refused at a port one here let go, and that gives the rest to `Elsewhere`.
export function loopbackWebSocket(Elsewhere: typeof WebSocket): typeof WebSocket {
	const [CONNECTING, OPEN, CLOSING, CLOSED] = [0, 1, 2, 3];

	// Each of a connection's events a task of its own, as a socket's I/O is in Node, so a port's messages and timers get
	// their turn between: debug-mcp's tests link hubs over a MessageChannel while they connect.
	function later(event: () => void): void {
		setTimeout(event, 0);
	}

	class LoopbackWebSocket extends EventTarget {
		public static readonly CONNECTING = CONNECTING;
		public static readonly OPEN = OPEN;
		public static readonly CLOSING = CLOSING;
		public static readonly CLOSED = CLOSED;
		public readonly CONNECTING = CONNECTING;
		public readonly OPEN = OPEN;
		public readonly CLOSING = CLOSING;
		public readonly CLOSED = CLOSED;
		public binaryType: BinaryType = "blob";
		public bufferedAmount = 0;
		public extensions = "";
		public protocol = "";
		public readyState = CONNECTING;
		public readonly url: string;
		public onclose: ((event: Event) => void) | null = null;
		public onerror: ((event: Event) => void) | null = null;
		public onmessage: ((event: MessageEvent) => void) | null = null;
		public onopen: ((event: Event) => void) | null = null;
		readonly #socket: Socket;
		#received = new Uint8Array(0);
		#closing = false;

		public constructor(url: string | URL, protocols?: string | string[]) {
			super();

			const target = new URL(url);
			const port = localPort(target);
			const server = serverRegistry.get(port);

			if (server === undefined && !freed.has(port)) {
				// eslint-disable-next-line no-constructor-return -- What `new WebSocket` makes for anywhere else is the host's own.
				return new Elsewhere(url, protocols) as unknown as LoopbackWebSocket;
			}

			this.url = target.href;
			this.#socket = upgradeSocket((data) => {
				this.#receive(data);
			});

			// (the server ending or dropping the connection closes it, as a socket's FIN does)
			const destroy = this.#socket.destroy.bind(this.#socket);

			this.#socket.destroy = (error?: Error) => {
				this.#finish(1006, "", false);

				return destroy(error);
			};

			this.#socket.end = () => this.#socket.destroy();

			const offered = typeof protocols === "string"
				? [protocols]
				: protocols ?? [];
			const headers: Record<string, string> = {
				"host": target.host,
				"connection": "Upgrade",
				"upgrade": "websocket",
				"sec-websocket-key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
				"sec-websocket-version": "13"
			};

			if (offered.length > 0) {
				headers["sec-websocket-protocol"] = offered.join(", ");
			}

			const request = IncomingMessage.fromRequest("GET", target.pathname + target.search, headers);

			later(() => {
				if (server === undefined || server.listenerCount("upgrade") === 0) {
					this.#fail();

					return;
				}

				server.emit("upgrade", request, this.#socket, Buffer.alloc(0));
			});
		}

		public send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
			if (this.readyState === CONNECTING) {
				throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
			}

			if (this.readyState !== OPEN) {
				return;
			}

			if (typeof data === "string") {
				this.#frame(0x01, new TextEncoder().encode(data));
			} else if (ArrayBuffer.isView(data)) {
				this.#frame(0x02, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
			} else if (data instanceof ArrayBuffer || data instanceof SharedArrayBuffer) {
				this.#frame(0x02, new Uint8Array(data));
			} else {
				throw new Error("Sending a Blob over a WebSocket is not yet implemented.");
			}
		}

		public close(code?: number, reason?: string): void {
			if (this.readyState === CLOSING || this.readyState === CLOSED) {
				return;
			}

			if (this.readyState === CONNECTING) {
				this.#fail();

				return;
			}

			this.readyState = CLOSING;
			this.#closing = true;
			this.#frame(0x08, code === undefined
				? new Uint8Array(0)
				: new Uint8Array([
						code >> 8,
						code & 0xFF,
						...new TextEncoder().encode(reason ?? "")
					]));
		}

		// A frame to the server, masked as a client's are.
		#frame(opcode: number, payload: Uint8Array): void {
			const frame = Buffer.from(_createWsFrame(opcode, payload, true));

			later(() => {
				this.#socket._receiveData(frame);
			});
		}

		// What the server wrote: its answer to the upgrade, then its frames.
		#receive(data: Uint8Array): void {
			const received = new Uint8Array(this.#received.length + data.length);

			received.set(this.#received);
			received.set(data, this.#received.length);
			this.#received = received;

			if (this.readyState === CONNECTING) {
				const end = Buffer.from(this.#received).indexOf("\r\n\r\n");

				if (end === -1) {
					return;
				}

				const head = Buffer.from(this.#received.subarray(0, end)).toString();

				this.#received = this.#received.subarray(end + 4);

				if (!head.startsWith("HTTP/1.1 101 ")) {
					this.#fail();

					return;
				}

				this.protocol = /^sec-websocket-protocol:(.*)$/imu.exec(head)?.[1].trim() ?? "";
				this.readyState = OPEN;
				this.#fire(new Event("open"));
			}

			for (let frame = _parseWsFrame(this.#received); frame !== null; frame = _parseWsFrame(this.#received)) {
				if ((this.#received[0] & 0x80) === 0) {
					throw new Error("A fragmented WebSocket message is not yet implemented.");
				}

				this.#received = this.#received.subarray(frame.totalLength);
				this.#answer(frame.opcode, frame.payload);
			}
		}

		#answer(opcode: number, payload: Uint8Array): void {
			if (opcode === 0x01 || opcode === 0x02) {
				const copy = payload.slice();
				let data: string | ArrayBuffer | Blob = new Blob([copy]);

				if (opcode === 0x01) {
					data = new TextDecoder().decode(payload);
				} else if (this.binaryType === "arraybuffer") {
					data = copy.buffer;
				}

				this.#fire(new MessageEvent("message", {
					"data": data,
					"origin": new URL(this.url).origin
				}));
			} else if (opcode === 0x08) {
				const code = payload.length >= 2
					? (payload[0] << 8) | payload[1]
					: 1005;

				if (!this.#closing) {
					this.#closing = true;
					this.#frame(0x08, payload.subarray(0, 2));
				}

				this.#finish(code, new TextDecoder().decode(payload.subarray(2)), true);
			} else if (opcode === 0x09) {
				this.#frame(0x0A, payload);
			}
		}

		#fail(): void {
			this.#fire(new Event("error"));
			this.#socket.destroy();
		}

		#finish(code: number, reason: string, wasClean: boolean): void {
			if (this.readyState === CLOSED) {
				return;
			}

			this.readyState = CLOSED;
			this.#fire(Object.assign(new Event("close"), { "code": code, "reason": reason, "wasClean": wasClean }));
		}

		#fire(event: Event): void {
			later(() => {
				const handler = Reflect.get(this, "on" + event.type) as ((event: Event) => void) | null;

				handler?.call(this, event);
				this.dispatchEvent(event);
			});
		}
	}

	return LoopbackWebSocket as unknown as typeof WebSocket;
}

export function setServerListenCallback(callback: ServerRegistryCallback | null): void {
	onServerListenCallback = callback;
}

export function setServerCloseCallback(callback: ((port: number) => void) | null): void {
	onServerCloseCallback = callback;
}

/**
 * HTTP Agent - manages connection persistence and reuse
 * This is a stub implementation for browser environment
 */
export interface AgentOptions {
	"keepAlive"?: boolean;
	"keepAliveMsecs"?: number;
	"maxSockets"?: number;
	"maxTotalSockets"?: number;
	"maxFreeSockets"?: number;
	"scheduling"?: "fifo" | "lifo";
	"timeout"?: number;
}

export class Agent extends EventEmitter {
	public maxSockets: number;
	public maxFreeSockets: number;
	public maxTotalSockets: number;
	public sockets: Record<string, Socket[]>;
	public freeSockets: Record<string, Socket[]>;
	public requests: Record<string, IncomingMessage[]>;
	public options: AgentOptions;

	public constructor(opts?: AgentOptions) {
		super();
		this.options = opts || {};
		this.maxSockets = opts?.maxSockets ?? Infinity;
		this.maxFreeSockets = opts?.maxFreeSockets ?? 256;
		this.maxTotalSockets = opts?.maxTotalSockets ?? Infinity;
		this.sockets = {};
		this.freeSockets = {};
		this.requests = {};
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API has these as instance methods. */
	public createConnection(
		_options: Record<string, unknown>,
		callback?: (err: Error | null, socket: Socket) => void
	): Socket {
		const socket = new Socket();

		if (callback) {
			callback(null, socket);
		}

		return socket;
	}

	public getName(options: { "host"?: string; "port"?: number; "localAddress"?: string }): string {
		const host = options.host || "localhost";
		const port = options.port || 80;

		return `${host}:${port}:${options.localAddress || ""}`;
	}

	public addRequest(_req: ClientRequest, _options: Record<string, unknown>): void {
    // Stub - in browser we use fetch instead
	}
	/* eslint-enable ts/class-methods-use-this */

	public destroy(): void {
    // Clean up - stub
		this.sockets = {};
		this.freeSockets = {};
		this.requests = {};
	}
}

// Global agent instance
export const globalAgent = new Agent();

/**
 * Parse a WebSocket frame from raw bytes.
 * Returns null if the buffer doesn't contain a complete frame.
 */
export function _parseWsFrame(data: Uint8Array): {
	"opcode": number;
	"payload": Uint8Array;
	"totalLength": number;
} | null {
	if (data.length < 2) {
		return null;
	}

	const opcode = data[0] & 0x0F;
	const masked = (data[1] & 0x80) !== 0;
	let payloadLength = data[1] & 0x7F;
	let offset = 2;

	if (payloadLength === 126) {
		if (data.length < 4) {
			return null;
		}

		payloadLength = (data[2] << 8) | data[3];
		offset = 4;
	} else if (payloadLength === 127) {
		if (data.length < 10) {
			return null;
		}

    // Use lower 32 bits (sufficient for WebSocket messages)
		payloadLength = (data[6] << 24) | (data[7] << 16) | (data[8] << 8) | data[9];
		offset = 10;
	}

	if (masked) {
		if (data.length < offset + 4 + payloadLength) {
			return null;
		}

		const maskKey = data.slice(offset, offset + 4);

		offset += 4;

		const payload = new Uint8Array(payloadLength);

		for (let index = 0; index < payloadLength; index++) {
			payload[index] = data[offset + index] ^ maskKey[index % 4];
		}

		return { "opcode": opcode, "payload": payload, "totalLength": offset + payloadLength };
	} else {
		if (data.length < offset + payloadLength) {
			return null;
		}

		const payload = data.slice(offset, offset + payloadLength);

		return { "opcode": opcode, "payload": payload, "totalLength": offset + payloadLength };
	}
}

/**
 * Create a WebSocket frame.
 * @param opcode - Frame opcode (0x01=text, 0x02=binary, 0x08=close, 0x09=ping, 0x0A=pong)
 * @param payload - Frame payload
 * @param masked - Whether to mask the payload (client→server frames are masked)
 */
export function _createWsFrame(opcode: number, payload: Uint8Array, masked: boolean): Uint8Array {
	const { length } = payload;
	let headerSize = 2;

	if (length > 125 && length <= 65535) {
		headerSize += 2;
	} else if (length > 65535) {
		headerSize += 8;
	}

	if (masked) {
		headerSize += 4;
	}

	const frame = new Uint8Array(headerSize + length);

	frame[0] = 0x80 | opcode; // FIN + opcode

	let offset = 2;

	if (length <= 125) {
		frame[1] = (masked ? 0x80 : 0) | length;
	} else if (length <= 65535) {
		frame[1] = (masked ? 0x80 : 0) | 126;
		frame[2] = (length >> 8) & 0xFF;
		frame[3] = length & 0xFF;
		offset = 4;
	} else {
		frame[1] = (masked ? 0x80 : 0) | 127;
		frame[2] = 0;
		frame[3] = 0;
		frame[4] = 0;
		frame[5] = 0;
		frame[6] = (length >> 24) & 0xFF;
		frame[7] = (length >> 16) & 0xFF;
		frame[8] = (length >> 8) & 0xFF;
		frame[9] = length & 0xFF;
		offset = 10;
	}

	if (masked) {
		const maskKey = new Uint8Array(4);

		if (typeof crypto !== "undefined" && crypto.getRandomValues) {
			crypto.getRandomValues(maskKey);
		} else {
			for (let index = 0; index < 4; index++) {
				maskKey[index] = Math.floor(Math.random() * 256);
			}
		}

		frame.set(maskKey, offset);
		offset += 4;
		for (let index = 0; index < length; index++) {
			frame[offset + index] = payload[index] ^ maskKey[index % 4];
		}
	} else {
		frame.set(payload, offset);
	}

	return frame;
}

export default {
	"Server": Server,
	"IncomingMessage": IncomingMessage,
	"ServerResponse": ServerResponse,
	"ClientRequest": ClientRequest,
	"createServer": createServer,
	"request": request,
	"get": get,
	"STATUS_CODES": STATUS_CODES,
	"METHODS": METHODS,
	"getServer": getServer,
	"getAllServers": getAllServers,
	"setServerListenCallback": setServerListenCallback,
	"setServerCloseCallback": setServerCloseCallback,
	"_createClientRequest": _createClientRequest,
	"Agent": Agent,
	"globalAgent": globalAgent,
	"_parseWsFrame": _parseWsFrame,
	"_createWsFrame": _createWsFrame
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A request made through a module's own client is sent with what it's given, at its own address, and answers with
	// what that sends back (D-45).
	const sent: string[] = [];
	const { get } = clientWith(async function(url) {
		sent.push(url);

		return Promise.resolve(new Response("answered", { "status": 200 }));
	}, "https");
	const body = await new Promise<string>(function(resolve) {
		get("https://asked.example/user", function(response) {
			let text = "";

			response.on("data", function(chunk) {
				text += new TextDecoder().decode(chunk as Uint8Array);
			});
			response.on("end", function() {
				resolve(text);
			});
		});
	});

	assert.deepEqual(sent, ["https://asked.example/user"]);
	assert.equal(body, "answered");

	// One that asks to be upgraded, as ws's client does, goes over a socket of its module's own, with the protocols it asks
	// for: what's written in frames is sent as messages, and what's sent back is read as frames.
	const reached: { "url": string; "protocols": string[] }[] = [];

	class Echoing {
		public readyState = 0;
		public protocol = "chat";
		public onopen: () => void;
		public onclose: (event: { "code": number }) => void;
		public onerror: () => void;
		public onmessage: (event: { "data": string }) => void;

		public constructor(url: string, protocols: string[]) {
			reached.push({ "url": url, "protocols": protocols });
			setTimeout(() => {
				if (url.includes("nowhere")) {
					this.readyState = 3;
					this.onerror();
					this.onclose({ "code": 1006 });
				} else {
					this.readyState = 1;
					this.onopen();
				}
			}, 0);
		}

		public send(data: string): void {
			this.onmessage({ "data": `echo ${data}` });
		}

		public close(): void {
			this.readyState = 3;
			this.onclose({ "code": 1000 });
		}
	}

	const upgrading = clientWith(async () => Promise.reject(new Error("It was sent as a request.")), "https", Echoing as unknown as typeof WebSocket);
	const headers = { "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Key": "a2V5", "Sec-WebSocket-Protocol": "chat, other" };
	const echoed = await new Promise<unknown[]>(function(resolve, reject) {
		upgrading.get({ "hostname": "live.example", "path": "/feed", "headers": headers }).on("error", reject).on("upgrade", function(response: IncomingMessage, socket: Socket) {
			socket.on("data", function(chunk: Uint8Array) {
				resolve([response.statusCode, response.headers["sec-websocket-protocol"], new TextDecoder().decode(_parseWsFrame(chunk).payload)]);
				socket.destroy();
			});
			socket.write(_createWsFrame(1, new TextEncoder().encode("hi"), true));
		});
	});

	assert.deepEqual(echoed, [101, "chat", "echo hi"]);
	assert.deepEqual(reached, [{ "url": "wss://live.example/feed", "protocols": ["chat", "other"] }]);
	await assert.rejects(new Promise(function(_, reject) {
		upgrading.get({ "hostname": "nowhere.example", "headers": headers }).on("error", reject);
	}), /Unable to connect to wss:\/\/nowhere\.example/u);

	// A port a server here let go refuses a fetch and a WebSocket, as Node's does: debug-mcp's relay takes the port then.
	const cookies = ["session=3f2a; Path=/", "theme=dark"];
	const server = createServer(function(_request, response) {
		response.setHeader("set-cookie", cookies);
		response.end("here");
	});

	await new Promise<void>(function(resolve) {
		server.listen(0, resolve);
	});

	const { port } = server.address();
	const address = `localhost:${String(port)}`;
	const fetchHere = loopback(async () => Promise.reject(new Error("It was sent elsewhere.")));

	assert.equal(await (await fetchHere(`http://${address}/`)).text(), "here");

	// Each cookie an answer sets stays its own, to a fetch and to http's client.
	assert.deepEqual((await fetchHere(`http://${address}/`)).headers.getSetCookie(), cookies);

	const answered = await new Promise<IncomingMessage>(function(resolve, reject) {
		clientWith(fetchHere, "http").get(`http://${address}/`, resolve).on("error", reject);
	});

	assert.deepEqual(answered.headers["set-cookie"], cookies);

	// A connection a server here ends says it closed at both ends: ws waits to hear it before its own server closes.
	const ended = new Promise<void>(function(resolve) {
		server.on("upgrade", function(_request, socket: Socket) {
			socket.on("close", resolve);
			socket.end();
		});
	});

	await new Promise(function(resolve) {
		new (loopbackWebSocket(undefined))(`ws://${address}`).onclose = resolve;
	});
	await ended;
	server.close();
	await assert.rejects(fetchHere(`http://${address}/`), function(error: Error) {
		return (error.cause as { "code": string }).code === "ECONNREFUSED";
	});

	const closed = await new Promise<CloseEvent>(function(resolve) {
		new (loopbackWebSocket(undefined))(`ws://${address}`).onclose = resolve;
	});

	assert.equal(closed.code, 1006);
}
