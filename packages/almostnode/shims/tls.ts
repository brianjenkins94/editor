/**
 * tls shim - TLS/SSL is not available in browser
 * Provides stubs that allow code to load without crashing
 */

import { EventEmitter } from "node:events";

export class TLSSocket extends EventEmitter {
	public authorized = false;
	public encrypted = true;

	public constructor(_socket?: unknown, _options?: unknown) {
		super();
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and there's no TLS connection in the editor */
	public getPeerCertificate(_detailed?: boolean): object {
		return {};
	}

	public getCipher(): { "name": string; "version": string } | null {
		return null;
	}

	public getProtocol(): string | null {
		return null;
	}

	public setServername(_name: string): void {
		// (there's no TLS connection in the editor to name)
	}

	public renegotiate(_options: unknown, _callback: (err: Error | null) => void): boolean {
		return false;
	}
	/* eslint-enable ts/class-methods-use-this */
}

export class Server extends EventEmitter {
	public constructor(_options?: unknown, _connectionListener?: (socket: TLSSocket) => void) {
		super();
	}

	public listen(..._args: unknown[]): this {
		return this;
	}

	public close(_callback?: (err?: Error) => void): this {
		return this;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and a TLS server in the editor never listens */
	public address(): { "port": number; "family": string; "address": string } | string | null {
		return null;
	}

	public getTicketKeys(): Buffer {
		return Buffer.from("");
	}

	public setTicketKeys(_keys: Buffer): void {
		// (a TLS server in the editor never listens, so it has no tickets to key)
	}

	public setSecureContext(_options: unknown): void {
		// (a TLS server in the editor never listens, so it has no context to set)
	}
	/* eslint-enable ts/class-methods-use-this */
}

export function createServer(_options?: unknown, _connectionListener?: (socket: TLSSocket) => void): Server {
	return new Server(_options, _connectionListener);
}

export function connect(_options: unknown, _callback?: () => void): TLSSocket {
	const socket = new TLSSocket();

	if (_callback) {
		setTimeout(_callback, 0);
	}

	return socket;
}

export const createSecureContext = (_options?: unknown) => ({});

export const getCiphers = () => ["TLS_AES_256_GCM_SHA384", "TLS_AES_128_GCM_SHA256"];

export const DEFAULT_ECDH_CURVE = "auto";
export const DEFAULT_MAX_VERSION = "TLSv1.3";
export const DEFAULT_MIN_VERSION = "TLSv1.2";

export const rootCertificates: string[] = [];

export default {
	"TLSSocket": TLSSocket,
	"Server": Server,
	"createServer": createServer,
	"connect": connect,
	"createSecureContext": createSecureContext,
	"getCiphers": getCiphers,
	"DEFAULT_ECDH_CURVE": DEFAULT_ECDH_CURVE,
	"DEFAULT_MAX_VERSION": DEFAULT_MAX_VERSION,
	"DEFAULT_MIN_VERSION": DEFAULT_MIN_VERSION,
	"rootCertificates": rootCertificates
};
