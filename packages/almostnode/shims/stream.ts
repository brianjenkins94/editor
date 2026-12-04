/**
 * Node.js Stream shim
 * Basic Readable and Writable stream implementations
 */

import { uint8ToBase64, uint8ToBinaryString, uint8ToHex } from "../utils/binary-encoding";
import { EventEmitter } from "./events";

const _encoder = new TextEncoder();
const _decoder = new TextDecoder("utf-8");

// Adds a listener without triggering auto-flow, by calling the base EventEmitter's addListener directly.
function addListenerInternal(emitter: EventEmitter, event: string | symbol, listener: (...args: unknown[]) => void): void {
	EventEmitter.prototype.addListener.call(emitter, event as string, listener);
}

export class Readable extends EventEmitter {
	public readable = true;
	public readableEnded = false;
	public readableFlowing: boolean | null = null;
	private _buffer: Uint8Array[] = [];
	private _ended = false;
	private _flowing = false;
	private _endEmitted = false;

	public constructor() {
		super();
	}

	/**
	 * Creates a Readable stream from an iterable or async iterable
	 * @param iterable - An iterable or async iterable to create the stream from
	 * @param options - Optional stream options
	 */
	public static from(
		iterable: Iterable<unknown> | AsyncIterable<unknown>,
		options?: { "objectMode"?: boolean; "highWaterMark"?: number }
	): Readable {
		const readable = new Readable();

		// Handle async iteration
		void (async () => {
			try {
				// Use for-await-of which works with both sync and async iterables
				for await (const chunk of iterable as AsyncIterable<unknown>) {
					if (chunk !== null && chunk !== undefined) {
						// Convert to Buffer if it's a string
						const data = typeof chunk === "string"
							? Buffer.from(chunk)
							: chunk;

						readable.push(data as Buffer);
					}
				}

				readable.push(null); // Signal end of stream
			} catch (err) {
				readable.destroy(err as Error);
			}
		})();

		return readable;
	}

	// Override on() to auto-flow when 'data' listener is added
	public on(event: string | symbol, listener: (...args: unknown[]) => void): this {
		addListenerInternal(this, event, listener);

    // In Node.js, adding a 'data' listener puts the stream into flowing mode
    // We need to resume even if ended, because we need to flush buffered data
		if (event === "data" && !this._flowing) {
      // Use queueMicrotask to allow all listeners to be added first
			queueMicrotask(() => {
				if (this.listenerCount("data") > 0 && !this._flowing) {
					this.resume();
				}
			});
		}

		return this;
	}

  // Also handle addListener (alias for on)
	public addListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		return this.on(event, listener);
	}

	public push(chunk: Uint8Array | string | null): boolean {
		if (chunk === null) {
			this._ended = true;
			this.readableEnded = true;
			this.readable = false;
      // Only emit 'end' immediately if already flowing and buffer is empty
      // Otherwise, 'end' will be emitted when resume() flushes the buffer
			if (this._flowing && this._buffer.length === 0 && !this._endEmitted) {
				this._endEmitted = true;
				queueMicrotask(() => this.emit("end"));
			}

			return false;
		}

		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this._buffer.push(buffer);

		if (this._flowing) {
			queueMicrotask(() => {
				this._flushBuffer();
			});
		}

		return true;
	}

	public read(size?: number): Buffer | null {
		if (this._buffer.length === 0) {
			return null;
		}

		if (size === undefined) {
			const result = Buffer.concat(this._buffer);

			this._buffer = [];

			return result;
		}

    // Read specific size
		const chunks: Uint8Array[] = [];
		let remaining = size;

		while (remaining > 0 && this._buffer.length > 0) {
			const [chunk] = this._buffer;

			if (chunk.length <= remaining) {
				chunks.push(this._buffer.shift());
				remaining -= chunk.length;
			} else {
				chunks.push(chunk.slice(0, remaining));
				this._buffer[0] = chunk.slice(remaining);
				remaining = 0;
			}
		}

		return chunks.length > 0
			? Buffer.concat(chunks)
			: null;
	}

	public resume(): this {
		this._flowing = true;
		this.readableFlowing = true;

    // Flush buffer and emit 'end' if needed
		this._flushBuffer();

		return this;
	}

	public pause(): this {
		this._flowing = false;
		this.readableFlowing = false;

		return this;
	}

	public pipe<T extends Writable | Duplex>(destination: T): T {
		this.on("data", (chunk: unknown) => {
			(destination as Writable).write(chunk as Uint8Array | string);
		});

		this.on("end", () => {
			(destination as Writable).end();
		});

		this.resume();

		return destination;
	}

	public unpipe(destination?: Writable): this {
		this.removeAllListeners("data");
		this.removeAllListeners("end");

		return this;
	}

	public setEncoding(encoding: string): this {
    // Simplified - just store encoding for reference
		return this;
	}

	public destroy(error?: Error): this {
		this._buffer = [];
		this._ended = true;
		this.readable = false;
		if (error) {
			this.emit("error", error);
		}

		this.emit("close");

		return this;
	}

	// eslint-disable-next-line ts/naming-convention -- underscored as Node's own stream internals are, so a subclass's own names don't collide with it
	private _flushBuffer(): void {
		while (this._buffer.length > 0 && this._flowing) {
			const data = this._buffer.shift();

			this.emit("data", data);
		}

		// Emit 'end' after buffer is flushed if stream has ended
		if (this._ended && this._buffer.length === 0 && !this._endEmitted) {
			this._endEmitted = true;
			this.emit("end");
		}
	}
}

export class Writable extends EventEmitter {
	public writable = true;
	public writableEnded = false;
	public writableFinished = false;
	private _chunks: Uint8Array[] = [];
	private _ended = false;

	public constructor() {
		super();
	}

	public write(
		chunk: Uint8Array | string,
		encodingOrCallback?: string | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
		if (this._ended) {
			const error = new Error("write after end");

			if (typeof encodingOrCallback === "function") {
				encodingOrCallback(error);
			} else if (callback) {
				callback(error);
			}

			return false;
		}

		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this._chunks.push(buffer);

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

	public end(
		chunkOrCallback?: Uint8Array | string | (() => void),
		encodingOrCallback?: string | (() => void),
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

		this._ended = true;
		this.writable = false;
		this.writableEnded = true;

		queueMicrotask(() => {
			this.writableFinished = true;
			this.emit("finish");
			if (callback) {
				callback();
			}
		});

		return this;
	}

	public getBuffer(): Buffer {
		return Buffer.concat(this._chunks);
	}

	public getBufferAsString(encoding: BufferEncoding = "utf8"): string {
		return this.getBuffer().toString(encoding);
	}

	public destroy(error?: Error): this {
		this._chunks = [];
		this._ended = true;
		this.writable = false;
		if (error) {
			this.emit("error", error);
		}

		this.emit("close");

		return this;
	}

	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public cork(): void {
		// (nothing is buffered in the editor, so there's nothing to hold back)
	}

	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public uncork(): void {
		// (nothing is buffered in the editor, so there's nothing to flush)
	}

	public setDefaultEncoding(encoding: string): this {
		return this;
	}
}

export class Duplex extends Readable {
	public writable = true;
	public writableEnded = false;
	public writableFinished = false;
	private readonly _writeChunks: Buffer[] = [];
	private _writeEnded = false;

	public write(
		chunk: Buffer | string,
		encodingOrCallback?: string | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
		if (this._writeEnded) {
			return false;
		}

		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this._writeChunks.push(buffer);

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

	public end(
		chunkOrCallback?: Buffer | string | (() => void),
		encodingOrCallback?: string | (() => void),
		callback?: () => void
	): this {
		if (typeof chunkOrCallback === "function") {
			callback = chunkOrCallback;
		} else if (chunkOrCallback !== undefined) {
			this.write(chunkOrCallback);
		}

		this._writeEnded = true;
		this.writable = false;
		this.writableEnded = true;

		queueMicrotask(() => {
			this.writableFinished = true;
			this.emit("finish");
			if (callback) {
				callback();
			}
		});

		return this;
	}
}

export class PassThrough extends Duplex {
	public constructor() {
		super();
	}

	public write(
		chunk: Buffer | string,
		encodingOrCallback?: string | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
    // Pass through to readable side
		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		this.push(buffer);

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
}

export class Transform extends Duplex {
	public constructor() {
		super();
	}

	/* eslint-disable ts/class-methods-use-this, ts/naming-convention -- Node's own names, which subclasses override */
	public _transform(
		chunk: Buffer | Uint8Array,
		encoding: string,
		callback: (error?: Error | null, data?: Buffer | Uint8Array) => void
	): void {
		// Default: pass through
		callback(null, chunk);
	}

	public _flush(callback: (error?: Error | null, data?: Buffer) => void): void {
		callback(null);
	}
	/* eslint-enable ts/class-methods-use-this, ts/naming-convention */

	public write(
		chunk: Buffer | string,
		encodingOrCallback?: string | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void
	): boolean {
		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;
		const encoding = typeof encodingOrCallback === "string"
			? encodingOrCallback
			: "utf8";
		const cb = typeof encodingOrCallback === "function"
			? encodingOrCallback
			: callback;

		this._transform(buffer, encoding, (error, data) => {
			if (error) {
				if (cb) {
					cb(error);
				}

				return;
			}

			if (data) {
				this.push(data);
			}

			if (cb) {
				cb(null);
			}
		});

		return true;
	}

	public end(
		chunkOrCallback?: Buffer | string | (() => void),
		encodingOrCallback?: string | (() => void),
		callback?: () => void
	): this {
    // Flush before ending
		this._flush((_error, data) => {
			if (data) {
				this.push(data);
			}
		});

		return super.end(chunkOrCallback, encodingOrCallback, callback);
	}
}

// Base Stream class that some code extends
export class Stream extends EventEmitter {
	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public pipe<T extends Writable>(destination: T): T {
		return destination;
	}
}

// Make Stream also have static references to all stream types
// This allows: const Stream = require('stream'); class X extends Stream {}
// And also: const { Readable } = require('stream');
(Stream as unknown as Record<string, unknown>).Readable = Readable;
(Stream as unknown as Record<string, unknown>).Writable = Writable;
(Stream as unknown as Record<string, unknown>).Duplex = Duplex;
(Stream as unknown as Record<string, unknown>).Transform = Transform;
(Stream as unknown as Record<string, unknown>).PassThrough = PassThrough;
(Stream as unknown as Record<string, unknown>).Stream = Stream;
// Also expose Readable.from on Stream for compatibility
// eslint-disable-next-line ts/unbound-method -- Readable.from doesn't use `this`
(Stream as unknown as Record<string, unknown>).from = Readable.from;

// Promises API
export const promises = {
	"pipeline": async (...streams: unknown[]): Promise<void> => {
    // Simplified pipeline
		return Promise.resolve();
	},
	"finished": async (stream: unknown): Promise<void> => {
		return Promise.resolve();
	}
};

export function pipeline(...args: unknown[]): unknown {
	const callback = args[args.length - 1];

	if (typeof callback === "function") {
		setTimeout(() => {
			(callback as () => void)();
		}, 0);
	}

	return args[args.length - 2] || args[0];
}

export function finished(stream: unknown, callback: (err?: Error) => void): () => void {
	setTimeout(() => {
		callback();
	}, 0);

	return () => {
		// (no listeners are attached, so there are none to remove)
	};
}

// Simple Buffer polyfill for browser
declare global {
	interface Window {
		// eslint-disable-next-line ts/naming-convention -- the global's own name
		"Buffer": typeof Buffer;
	}
}

class BufferPolyfill extends Uint8Array {
  // BYTES_PER_ELEMENT for TypedArray compatibility
	// eslint-disable-next-line ts/naming-convention -- TypedArray's own name
	public static readonly BYTES_PER_ELEMENT = 1;

  // Overloads for Buffer.from compatibility
	public static from(arrayLike: ArrayLike<number>): BufferPolyfill;
	public static from<T>(arrayLike: ArrayLike<T>, mapfn: (v: T, k: number) => number, thisArg?: unknown): BufferPolyfill;
	public static from(data: string, encoding?: string): BufferPolyfill;
	public static from(data: ArrayBuffer | Uint8Array): BufferPolyfill;
	public static from(data: Iterable<number>): BufferPolyfill;
	public static from(
		value: string | ArrayBuffer | Uint8Array | number[] | ArrayLike<number> | Iterable<number>,
		encodingOrMapfn?: string | ((v: unknown, k: number) => number),
		thisArg?: unknown
	): BufferPolyfill {
    // Handle Uint8Array.from signature (mapfn, thisArg)
		if (typeof encodingOrMapfn === "function") {
			const arrayLike = value as ArrayLike<number>;
			const mapped = Array.from(arrayLike, encodingOrMapfn as (v: number, k: number) => number, thisArg);

			return new BufferPolyfill(mapped);
		}

		const data = value as string | ArrayBuffer | Uint8Array | number[];
		const encoding = encodingOrMapfn;

		if (Array.isArray(data)) {
			return new BufferPolyfill(data);
		}

		if (typeof data === "string") {
			const enc = (encoding || "utf8").toLowerCase();

			if (enc === "base64" || enc === "base64url") {
        // Convert base64url to base64 if needed
				let base64 = data;

				if (enc === "base64url") {
					base64 = data.replace(/-/gu, "+").replace(/_/gu, "/");
          // Add padding if needed
					while (base64.length % 4 !== 0) {
						base64 += "=";
					}
				}

				const binary = atob(base64);
				const bytes = new Uint8Array(binary.length);

				for (let index = 0; index < binary.length; index++) {
					bytes[index] = binary.charCodeAt(index);
				}

				return new BufferPolyfill(bytes);
			}

			if (enc === "hex") {
				const bytes = new Uint8Array(data.length / 2);

				for (let index = 0; index < data.length; index += 2) {
					bytes[index / 2] = Number.parseInt(data.slice(index, index + 2), 16);
				}

				return new BufferPolyfill(bytes);
			}

			if (enc === "latin1" || enc === "binary") {
				const bytes = new Uint8Array(data.length);

				for (let index = 0; index < data.length; index++) {
					bytes[index] = data.charCodeAt(index) & 0xFF;
				}

				return new BufferPolyfill(bytes);
			}

      // Default: utf8
			const bytes = _encoder.encode(data);

			return new BufferPolyfill(bytes);
		}

		if (data instanceof ArrayBuffer) {
			return new BufferPolyfill(data);
		}

		return new BufferPolyfill(data);
	}

	public static alloc(size: number, fill?: number): BufferPolyfill {
		const buffer = new BufferPolyfill(size);

		if (fill !== undefined) {
			buffer.fill(fill);
		}

		return buffer;
	}

	public static allocUnsafe(size: number): BufferPolyfill {
		return new BufferPolyfill(size);
	}

	public static allocUnsafeSlow(size: number): BufferPolyfill {
		return new BufferPolyfill(size);
	}

	public static concat(buffers: (Uint8Array | BufferPolyfill)[]): BufferPolyfill {
		const totalLength = buffers.reduce((sum, buf) => sum + buf.length, 0);
		const result = new BufferPolyfill(totalLength);
		let offset = 0;

		for (const buf of buffers) {
			result.set(buf, offset);
			offset += buf.length;
		}

		return result;
	}

	public static isBuffer(obj: unknown): obj is BufferPolyfill {
		return obj instanceof BufferPolyfill || obj instanceof Uint8Array;
	}

	public static isEncoding(encoding: string): boolean {
		return [
			"utf8",
			"utf-8",
			"ascii",
			"latin1",
			"binary",
			"base64",
			"base64url",
			"hex"
		].includes(encoding.toLowerCase());
	}

	public static byteLength(string: string, encoding?: string): number {
		const enc = (encoding || "utf8").toLowerCase();

		if (enc === "base64" || enc === "base64url") {
      // Remove padding and calculate
			const base64 = string.replace(/[=]/gu, "");

			return Math.floor(base64.length * 3 / 4);
		}

		if (enc === "hex") {
			return string.length / 2;
		}

		return _encoder.encode(string).length;
	}

	public toString(encoding: BufferEncoding = "utf8"): string {
		const enc = (encoding || "utf8").toLowerCase();

		if (enc === "base64") {
			return uint8ToBase64(this);
		}

		if (enc === "base64url") {
			return uint8ToBase64(this).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/[=]/gu, "");
		}

		if (enc === "hex") {
			return uint8ToHex(this);
		}

		if (enc === "latin1" || enc === "binary") {
			return uint8ToBinaryString(this);
		}

    // Default: utf8
		return _decoder.decode(this);
	}

	public slice(start?: number, end?: number): BufferPolyfill {
		return new BufferPolyfill(super.slice(start, end));
	}

	public subarray(start?: number, end?: number): BufferPolyfill {
		return new BufferPolyfill(super.subarray(start, end));
	}

	public write(string: string, offset?: number): number {
		const bytes = _encoder.encode(string);

		this.set(bytes, offset || 0);

		return bytes.length;
	}

	public copy(target: BufferPolyfill, targetStart?: number, sourceStart?: number, sourceEnd?: number): number {
		const src = this.subarray(sourceStart || 0, sourceEnd);

		target.set(src, targetStart || 0);

		return src.length;
	}

	public compare(otherBuffer: Uint8Array): number {
		const len = Math.min(this.length, otherBuffer.length);

		for (let index = 0; index < len; index++) {
			if (this[index] < otherBuffer[index]) {
				return -1;
			}

			if (this[index] > otherBuffer[index]) {
				return 1;
			}
		}

		if (this.length < otherBuffer.length) {
			return -1;
		}

		if (this.length > otherBuffer.length) {
			return 1;
		}

		return 0;
	}

	public equals(otherBuffer: Uint8Array): boolean {
		return this.compare(otherBuffer) === 0;
	}

	public toJSON(): { "type": string; "data": number[] } {
		return {
			"type": "Buffer",
			"data": Array.from(this)
		};
	}

  // Add Object prototype methods that TypedArrays don't have directly
	public hasOwnProperty(prop: PropertyKey): boolean {
		return Object.hasOwn(this, prop);
	}

	public readUInt8(offset: number): number {
		return this[offset];
	}

	public readUInt16BE(offset: number): number {
		return (this[offset] << 8) | this[offset + 1];
	}

	public readUInt16LE(offset: number): number {
		return this[offset] | (this[offset + 1] << 8);
	}

	public readUInt32BE(offset: number): number {
		return (this[offset] << 24) | (this[offset + 1] << 16) | (this[offset + 2] << 8) | this[offset + 3];
	}

	public readUInt32LE(offset: number): number {
		return this[offset] | (this[offset + 1] << 8) | (this[offset + 2] << 16) | (this[offset + 3] << 24);
	}

	public writeUInt8(value: number, offset: number): number {
		this[offset] = value & 0xFF;

		return offset + 1;
	}

	public writeUInt16BE(value: number, offset: number): number {
		this[offset] = (value >> 8) & 0xFF;
		this[offset + 1] = value & 0xFF;

		return offset + 2;
	}

	public writeUInt16LE(value: number, offset: number): number {
		this[offset] = value & 0xFF;
		this[offset + 1] = (value >> 8) & 0xFF;

		return offset + 2;
	}

	public writeUInt32BE(value: number, offset: number): number {
		this[offset] = (value >> 24) & 0xFF;
		this[offset + 1] = (value >> 16) & 0xFF;
		this[offset + 2] = (value >> 8) & 0xFF;
		this[offset + 3] = value & 0xFF;

		return offset + 4;
	}

	public writeUInt32LE(value: number, offset: number): number {
		this[offset] = value & 0xFF;
		this[offset + 1] = (value >> 8) & 0xFF;
		this[offset + 2] = (value >> 16) & 0xFF;
		this[offset + 3] = (value >> 24) & 0xFF;

		return offset + 4;
	}

  // Lowercase aliases for UInt methods (Node.js Buffer API compatibility)
	public readUint8(offset: number): number {
		return this.readUInt8(offset);
	}

	public readUint16BE(offset: number): number {
		return this.readUInt16BE(offset);
	}

	public readUint16LE(offset: number): number {
		return this.readUInt16LE(offset);
	}

	public readUint32BE(offset: number): number {
		return this.readUInt32BE(offset);
	}

	public readUint32LE(offset: number): number {
		return this.readUInt32LE(offset);
	}

	public writeUint8(value: number, offset: number): number {
		return this.writeUInt8(value, offset);
	}

	public writeUint16BE(value: number, offset: number): number {
		return this.writeUInt16BE(value, offset);
	}

	public writeUint16LE(value: number, offset: number): number {
		return this.writeUInt16LE(value, offset);
	}

	public writeUint32BE(value: number, offset: number): number {
		return this.writeUInt32BE(value, offset);
	}

	public writeUint32LE(value: number, offset: number): number {
		return this.writeUInt32LE(value, offset);
	}

  // Signed integer methods
	public readInt8(offset: number): number {
		const val = this[offset];

		return val & 0x80
			? val - 0x100
			: val;
	}

	public readInt16BE(offset: number): number {
		const val = this.readUInt16BE(offset);

		return val & 0x8000
			? val - 0x10000
			: val;
	}

	public readInt16LE(offset: number): number {
		const val = this.readUInt16LE(offset);

		return val & 0x8000
			? val - 0x10000
			: val;
	}

	public readInt32BE(offset: number): number {
		const val = this.readUInt32BE(offset);

		return val | 0; // Convert to signed 32-bit
	}

	public readInt32LE(offset: number): number {
		const val = this.readUInt32LE(offset);

		return val | 0; // Convert to signed 32-bit
	}

	public writeInt8(value: number, offset: number): number {
		this[offset] = value & 0xFF;

		return offset + 1;
	}

	public writeInt16BE(value: number, offset: number): number {
		return this.writeUInt16BE(value & 0xFFFF, offset);
	}

	public writeInt16LE(value: number, offset: number): number {
		return this.writeUInt16LE(value & 0xFFFF, offset);
	}

	public writeInt32BE(value: number, offset: number): number {
		return this.writeUInt32BE(value >>> 0, offset);
	}

	public writeInt32LE(value: number, offset: number): number {
		return this.writeUInt32LE(value >>> 0, offset);
	}

  // BigInt methods (64-bit)
	public readBigUInt64LE(offset: number): bigint {
		const lo = BigInt(this[offset] | (this[offset + 1] << 8) | (this[offset + 2] << 16) | (this[offset + 3] << 24)) & 0xFFFFFFFFn;
		const hi = BigInt(this[offset + 4] | (this[offset + 5] << 8) | (this[offset + 6] << 16) | (this[offset + 7] << 24)) & 0xFFFFFFFFn;

		return lo | (hi << 32n);
	}

	public readBigUInt64BE(offset: number): bigint {
		const hi = BigInt(this[offset] << 24 | this[offset + 1] << 16 | this[offset + 2] << 8 | this[offset + 3]) & 0xFFFFFFFFn;
		const lo = BigInt(this[offset + 4] << 24 | this[offset + 5] << 16 | this[offset + 6] << 8 | this[offset + 7]) & 0xFFFFFFFFn;

		return lo | (hi << 32n);
	}

	public readBigInt64LE(offset: number): bigint {
		const val = this.readBigUInt64LE(offset);

    // If high bit is set, it's negative
		if (val >= 0x8000000000000000n) {
			return val - 0x10000000000000000n;
		}

		return val;
	}

	public readBigInt64BE(offset: number): bigint {
		const val = this.readBigUInt64BE(offset);

    // If high bit is set, it's negative
		if (val >= 0x8000000000000000n) {
			return val - 0x10000000000000000n;
		}

		return val;
	}

	public writeBigUInt64LE(value: bigint, offset: number): number {
		const lo = value & 0xFFFFFFFFn;
		const hi = (value >> 32n) & 0xFFFFFFFFn;

		this[offset] = Number(lo & 0xFFn);
		this[offset + 1] = Number((lo >> 8n) & 0xFFn);
		this[offset + 2] = Number((lo >> 16n) & 0xFFn);
		this[offset + 3] = Number((lo >> 24n) & 0xFFn);
		this[offset + 4] = Number(hi & 0xFFn);
		this[offset + 5] = Number((hi >> 8n) & 0xFFn);
		this[offset + 6] = Number((hi >> 16n) & 0xFFn);
		this[offset + 7] = Number((hi >> 24n) & 0xFFn);

		return offset + 8;
	}

	public writeBigUInt64BE(value: bigint, offset: number): number {
		const lo = value & 0xFFFFFFFFn;
		const hi = (value >> 32n) & 0xFFFFFFFFn;

		this[offset] = Number((hi >> 24n) & 0xFFn);
		this[offset + 1] = Number((hi >> 16n) & 0xFFn);
		this[offset + 2] = Number((hi >> 8n) & 0xFFn);
		this[offset + 3] = Number(hi & 0xFFn);
		this[offset + 4] = Number((lo >> 24n) & 0xFFn);
		this[offset + 5] = Number((lo >> 16n) & 0xFFn);
		this[offset + 6] = Number((lo >> 8n) & 0xFFn);
		this[offset + 7] = Number(lo & 0xFFn);

		return offset + 8;
	}

	public writeBigInt64LE(value: bigint, offset: number): number {
    // Convert signed to unsigned representation
		const unsigned = value < 0n
			? value + 0x10000000000000000n
			: value;

		return this.writeBigUInt64LE(unsigned, offset);
	}

	public writeBigInt64BE(value: bigint, offset: number): number {
    // Convert signed to unsigned representation
		const unsigned = value < 0n
			? value + 0x10000000000000000n
			: value;

		return this.writeBigUInt64BE(unsigned, offset);
	}

  // Lowercase aliases for BigInt methods (Node.js Buffer API compatibility)
	public readBigUint64LE(offset: number): bigint {
		return this.readBigUInt64LE(offset);
	}

	public readBigUint64BE(offset: number): bigint {
		return this.readBigUInt64BE(offset);
	}

	public writeBigUint64LE(value: bigint, offset: number): number {
		return this.writeBigUInt64LE(value, offset);
	}

	public writeBigUint64BE(value: bigint, offset: number): number {
		return this.writeBigUInt64BE(value, offset);
	}

  // Float methods
	public readFloatLE(offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 4);

		return view.getFloat32(0, true);
	}

	public readFloatBE(offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 4);

		return view.getFloat32(0, false);
	}

	public readDoubleLE(offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 8);

		return view.getFloat64(0, true);
	}

	public readDoubleBE(offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 8);

		return view.getFloat64(0, false);
	}

	public writeFloatLE(value: number, offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 4);

		view.setFloat32(0, value, true);

		return offset + 4;
	}

	public writeFloatBE(value: number, offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 4);

		view.setFloat32(0, value, false);

		return offset + 4;
	}

	public writeDoubleLE(value: number, offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 8);

		view.setFloat64(0, value, true);

		return offset + 8;
	}

	public writeDoubleBE(value: number, offset: number): number {
		const view = new DataView(this.buffer, this.byteOffset + offset, 8);

		view.setFloat64(0, value, false);

		return offset + 8;
	}

  // Variable-length unsigned integer methods
	public readUIntLE(offset: number, byteLength: number): number {
		let val = 0;
		let mul = 1;

		for (let index = 0; index < byteLength; index++) {
			val += this[offset + index] * mul;
			mul *= 0x100;
		}

		return val;
	}

	public readUintLE(offset: number, byteLength: number): number {
		return this.readUIntLE(offset, byteLength);
	}

	public readUIntBE(offset: number, byteLength: number): number {
		let val = 0;
		let mul = 1;

		for (let index = byteLength - 1; index >= 0; index--) {
			val += this[offset + index] * mul;
			mul *= 0x100;
		}

		return val;
	}

	public readUintBE(offset: number, byteLength: number): number {
		return this.readUIntBE(offset, byteLength);
	}

	public readIntLE(offset: number, byteLength: number): number {
		let val = this.readUIntLE(offset, byteLength);
		const limit = 2 ** ((byteLength * 8) - 1);

		if (val >= limit) {
			val -= 2 ** (byteLength * 8);
		}

		return val;
	}

	public readIntBE(offset: number, byteLength: number): number {
		let val = this.readUIntBE(offset, byteLength);
		const limit = 2 ** ((byteLength * 8) - 1);

		if (val >= limit) {
			val -= 2 ** (byteLength * 8);
		}

		return val;
	}

	public writeUIntLE(value: number, offset: number, byteLength: number): number {
		let val = value;

		for (let index = 0; index < byteLength; index++) {
			this[offset + index] = val & 0xFF;
			val = Math.floor(val / 0x100);
		}

		return offset + byteLength;
	}

	public writeUintLE(value: number, offset: number, byteLength: number): number {
		return this.writeUIntLE(value, offset, byteLength);
	}

	public writeUIntBE(value: number, offset: number, byteLength: number): number {
		let val = value;

		for (let index = byteLength - 1; index >= 0; index--) {
			this[offset + index] = val & 0xFF;
			val = Math.floor(val / 0x100);
		}

		return offset + byteLength;
	}

	public writeUintBE(value: number, offset: number, byteLength: number): number {
		return this.writeUIntBE(value, offset, byteLength);
	}

	public writeIntLE(value: number, offset: number, byteLength: number): number {
		let val = value;

		if (val < 0) {
			val += 2 ** (byteLength * 8);
		}

		return this.writeUIntLE(val, offset, byteLength);
	}

	public writeIntBE(value: number, offset: number, byteLength: number): number {
		let val = value;

		if (val < 0) {
			val += 2 ** (byteLength * 8);
		}

		return this.writeUIntBE(val, offset, byteLength);
	}

  // Swap methods
	public swap16(): this {
		const len = this.length;

		if (len % 2 !== 0) {
			throw new RangeError("Buffer size must be a multiple of 16-bits");
		}

		for (let index = 0; index < len; index += 2) {
			const first = this[index];

			this[index] = this[index + 1];
			this[index + 1] = first;
		}

		return this;
	}

	public swap32(): this {
		const len = this.length;

		if (len % 4 !== 0) {
			throw new RangeError("Buffer size must be a multiple of 32-bits");
		}

		for (let index = 0; index < len; index += 4) {
			const first = this[index];
			const second = this[index + 1];

			this[index] = this[index + 3];
			this[index + 1] = this[index + 2];
			this[index + 2] = second;
			this[index + 3] = first;
		}

		return this;
	}

	public swap64(): this {
		const len = this.length;

		if (len % 8 !== 0) {
			throw new RangeError("Buffer size must be a multiple of 64-bits");
		}

		for (let index = 0; index < len; index += 8) {
			const first = this[index];
			const second = this[index + 1];
			const third = this[index + 2];
			const fourth = this[index + 3];

			this[index] = this[index + 7];
			this[index + 1] = this[index + 6];
			this[index + 2] = this[index + 5];
			this[index + 3] = this[index + 4];
			this[index + 4] = fourth;
			this[index + 5] = third;
			this[index + 6] = second;
			this[index + 7] = first;
		}

		return this;
	}
}

// Set global Buffer if not defined
if (typeof globalThis.Buffer === "undefined") {
	(globalThis as unknown as Record<string, unknown>)["Buffer"] = BufferPolyfill;
}

export { BufferPolyfill as Buffer };

// Add remaining properties to Stream for require('stream') compatibility
(Stream as unknown as Record<string, unknown>).pipeline = pipeline;
(Stream as unknown as Record<string, unknown>).finished = finished;
(Stream as unknown as Record<string, unknown>).promises = promises;

// Export Stream as default so `require('stream')` returns Stream class
// which can be extended and also has all stream types as properties
export default Stream;
