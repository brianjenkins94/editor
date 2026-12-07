/**
 * http2 shim - HTTP/2 is not available in browser
 */

import { EventEmitter } from "node:events";

export class Http2Session extends EventEmitter {
	public readonly destroyed: boolean = false;
	public readonly encrypted: boolean = false;
	public readonly closed: boolean = false;

	/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
	public close(_callback?: () => void): void {
		if (_callback) {
			setTimeout(_callback, 0);
		}
	}

	public destroy(_error?: Error, _code?: number): void {
		// (there's no connection to tear down in the browser)
	}

	public ping(_callback: (err: Error | null, duration: number, payload: Buffer) => void): boolean {
		return false;
	}

	public ref(): void {
		// (there's no socket to hold the event loop open)
	}

	public unref(): void {
		// (there's no socket to hold the event loop open)
	}
	/* eslint-enable ts/class-methods-use-this */

	public setTimeout(_msecs: number, _callback?: () => void): this {
		return this;
	}
}

export class ClientHttp2Session extends Http2Session {}
export class ServerHttp2Session extends Http2Session {}

export class Http2Stream extends EventEmitter {
	public readonly id: number = 0;
	public readonly pending: boolean = false;
	public readonly destroyed: boolean = false;
	public readonly closed: boolean = false;

	/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
	public close(_code?: number, _callback?: () => void): void {
		// (there's no stream to close in the browser)
	}

	public priority(_options: unknown): void {
		// (there's no stream to prioritize in the browser)
	}
	/* eslint-enable ts/class-methods-use-this */

	public setTimeout(_msecs: number, _callback?: () => void): this {
		return this;
	}

	public end(_data?: unknown, _encoding?: string, _callback?: () => void): this {
		return this;
	}
}

export class Http2ServerRequest extends EventEmitter {}
export class Http2ServerResponse extends EventEmitter {
	public writeHead(_statusCode: number, _headers?: object): this {
		return this;
	}

	public end(_data?: unknown): this {
		return this;
	}
}

export function createServer(_options?: unknown, _onRequestHandler?: unknown): EventEmitter {
	return new EventEmitter();
}

export function createSecureServer(_options?: unknown, _onRequestHandler?: unknown): EventEmitter {
	return new EventEmitter();
}

export function connect(_authority: string, _options?: unknown, _listener?: () => void): ClientHttp2Session {
	return new ClientHttp2Session();
}

export const constants = {
	"NGHTTP2_SESSION_SERVER": 0,
	"NGHTTP2_SESSION_CLIENT": 1,
	"HTTP2_HEADER_STATUS": ":status",
	"HTTP2_HEADER_METHOD": ":method",
	"HTTP2_HEADER_AUTHORITY": ":authority",
	"HTTP2_HEADER_SCHEME": ":scheme",
	"HTTP2_HEADER_PATH": ":path",
	"HTTP_STATUS_OK": 200,
	"HTTP_STATUS_NOT_FOUND": 404
};

export function getDefaultSettings(): object {
	return {};
}

export function getPackedSettings(_settings?: object): Buffer {
	return Buffer.from("");
}

export function getUnpackedSettings(_buf: Buffer): object {
	return {};
}

export const sensitiveHeaders = Symbol("sensitiveHeaders");

export default {
	"Http2Session": Http2Session,
	"ClientHttp2Session": ClientHttp2Session,
	"ServerHttp2Session": ServerHttp2Session,
	"Http2Stream": Http2Stream,
	"Http2ServerRequest": Http2ServerRequest,
	"Http2ServerResponse": Http2ServerResponse,
	"createServer": createServer,
	"createSecureServer": createSecureServer,
	"connect": connect,
	"constants": constants,
	"getDefaultSettings": getDefaultSettings,
	"getPackedSettings": getPackedSettings,
	"getUnpackedSettings": getUnpackedSettings,
	"sensitiveHeaders": sensitiveHeaders
};
