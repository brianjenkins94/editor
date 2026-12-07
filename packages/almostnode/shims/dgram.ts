/**
 * dgram shim - UDP sockets are not available in browser
 */

import { EventEmitter } from "node:events";

export class Socket extends EventEmitter {
	public bind(_port?: number, _address?: string, _callback?: () => void): this {
		if (_callback) {
			setTimeout(_callback, 0);
		}

		return this;
	}

	public close(_callback?: () => void): this {
		if (_callback) {
			setTimeout(_callback, 0);
		}

		return this;
	}

	public ref(): this {
		return this;
	}

	public unref(): this {
		return this;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and UDP doesn't reach the network from the editor */
	public send(_msg: Buffer | string, _offset?: number, _length?: number, _port?: number, _address?: string, _callback?: (error: Error | null, bytes: number) => void): void {
		if (_callback) {
			setTimeout(_callback, 0, null, 0);
		}
	}

	public address(): { "address": string; "family": string; "port": number } {
		return { "address": "0.0.0.0", "family": "IPv4", "port": 0 };
	}

	public setBroadcast(_flag: boolean): void {
		// (UDP doesn't reach the network from the editor, so there's nothing to broadcast to)
	}

	public setTTL(_ttl: number): number {
		return _ttl;
	}

	public setMulticastTTL(_ttl: number): number {
		return _ttl;
	}

	public setMulticastLoopback(_flag: boolean): boolean {
		return _flag;
	}

	public setMulticastInterface(_multicastInterface: string): void {
		// (UDP doesn't reach the network from the editor, so there's no interface to pick)
	}

	public addMembership(_multicastAddress: string, _multicastInterface?: string): void {
		// (UDP doesn't reach the network from the editor, so there's no group to join)
	}

	public dropMembership(_multicastAddress: string, _multicastInterface?: string): void {
		// (UDP doesn't reach the network from the editor, so there's no group to leave)
	}

	public setRecvBufferSize(_size: number): void {
		// (nothing is buffered in the editor, so there's no buffer to size)
	}

	public setSendBufferSize(_size: number): void {
		// (nothing is buffered in the editor, so there's no buffer to size)
	}

	public getRecvBufferSize(): number {
		return 0;
	}

	public getSendBufferSize(): number {
		return 0;
	}
	/* eslint-enable ts/class-methods-use-this */
}

export function createSocket(_type: string | object, _callback?: (msg: Buffer, rinfo: object) => void): Socket {
	return new Socket();
}

export default {
	"Socket": Socket,
	"createSocket": createSocket
};
