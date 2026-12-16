/**
 * Node.js Stream shim
 * Basic Readable and Writable stream implementations
 */

import { EventEmitter } from "node:events";
import { isEntry } from "@brianjenkins94/util/env";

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
	private "encoding": BufferEncoding | undefined;
	private _asked = false;
	private readonly _atOnce: number;

	public constructor(options: { "highWaterMark"?: number; "objectMode"?: boolean } = {}) {
		super();
		this._atOnce = options.highWaterMark ?? (options.objectMode === true
			? 16
			: 65536);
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
	public override on(event: string | symbol, listener: (...args: unknown[]) => void): this {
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

		// (one read with read() hears what was pushed before it listened, and the end once it has read it all, as ESLint
		// reads its stdin)
		if (event === "readable") {
			queueMicrotask(() => {
				this.readableNow();
			});
		}

		return this;
	}

  // Also handle addListener (alias for on)
	public override addListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		return this.on(event, listener);
	}

	public push(chunk: Uint8Array | string | null): boolean {
		this._asked = false;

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

			this.readableSoon();

			return false;
		}

		const buffer = typeof chunk === "string"
			? Buffer.from(chunk)
			: chunk;

		queueMicrotask(() => {
			this.ask();
		});

		// (one flowing with nothing waiting hears it as it's pushed, as Node's does)
		if (this._flowing && this._buffer.length === 0) {
			this.emit("data", this.given(buffer));

			return true;
		}

		this._buffer.push(buffer);

		if (this._flowing) {
			queueMicrotask(() => {
				this._flushBuffer();
			});
		}

		this.readableSoon();

		return true;
	}

	public read(size?: number): Buffer | string | null {
		if (this._buffer.length === 0) {
			return null;
		}

		if (size === undefined) {
			const result = Buffer.concat(this._buffer);

			this._buffer = [];

			return this.given(result);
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
			? this.given(Buffer.concat(chunks))
			: null;
	}

	// (it flows from the next microtask, as Node's from the next tick, so what's attached after resume() hears it)
	public resume(): this {
		this._flowing = true;
		this.readableFlowing = true;

		queueMicrotask(() => {
			this._flushBuffer();
			this.ask();
		});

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

	// Each chunk as it comes, until the stream ends, as Node's does: debug-mcp's sessions.ts reads a request's body so.
	public async *[Symbol.asyncIterator](): AsyncGenerator {
		const chunks: unknown[] = [];
		const waiting: (() => void)[] = [];
		let ended = this._endEmitted;
		let failed: unknown;

		function wake(): void {
			for (const resolve of waiting.splice(0)) {
				resolve();
			}
		}

		function arrival(): Promise<void> {
			return new Promise(function(resolve) {
				waiting.push(resolve);
			});
		}

		this.on("data", function(chunk) {
			chunks.push(chunk);
			wake();
		});

		this.once("end", function() {
			ended = true;
			wake();
		});

		this.once("close", function() {
			ended = true;
			wake();
		});

		this.once("error", function(error) {
			failed = error;
			wake();
		});

		for (;;) {
			if (chunks.length > 0) {
				yield chunks.shift();
			} else if (failed !== undefined) {
				throw failed;
			} else if (ended) {
				return;
			} else {
				await arrival();
			}
		}
	}

	// (what it gives is then a string, as Node's is, as a program that trims its stdin reads it)
	public setEncoding(encoding: BufferEncoding): this {
		this.encoding = encoding;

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

	// A subclass's _read is asked for more while what it gives is heard, and not again until it has pushed, as Node's is:
	// readdirp lists a folder so, for the watcher in Vite.
	private ask(): void {
		const read = Reflect.get(this, "_read") as ((size: number) => void) | undefined;

		if (read !== undefined && this._flowing && !this._ended && !this._asked) {
			this._asked = true;
			read.call(this, this._atOnce);
		}
	}

	private given(bytes: Uint8Array): Buffer | string {
		return this.encoding === undefined
			? bytes as Buffer
			: Buffer.from(bytes).toString(this.encoding);
	}

	private readableSoon(): void {
		if (!this._flowing && this.listenerCount("readable") > 0) {
			queueMicrotask(() => {
				this.readableNow();
			});
		}
	}

	private readableNow(): void {
		if (this._flowing || this._endEmitted) {
			return;
		}

		if (this._buffer.length > 0 || this._ended) {
			this.emit("readable");
		}

		if (this._ended && this._buffer.length === 0 && !this._endEmitted) {
			this._endEmitted = true;
			this.emit("end");
		}
	}

	// eslint-disable-next-line ts/naming-convention -- underscored as Node's own stream internals are, so a subclass's own names don't collide with it
	private _flushBuffer(): void {
		while (this._buffer.length > 0 && this._flowing) {
			const data = this._buffer.shift();

			this.emit("data", this.given(data));
		}

		// Emit 'end' after buffer is flushed if stream has ended
		if (this._ended && this._buffer.length === 0 && !this._endEmitted) {
			this._endEmitted = true;
			this.emit("end");
		}
	}
}

type WriteCallback = (error?: Error | null) => void;

export class Writable extends EventEmitter {
	public writable = true;
	public writableEnded = false;
	public writableFinished = false;
	// (Node's own, which ws reads)
	public _writableState = {
		"finished": false,
		"errorEmitted": false,
		"needDrain": false,
		"length": 0
	};

	private _chunks: Uint8Array[] = [];
	private _ended = false;
	private _finishing = false;
	private _writing = false;
	private readonly _pending: [Uint8Array, WriteCallback | undefined][] = [];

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
		const cb = typeof encodingOrCallback === "function"
			? encodingOrCallback
			: callback;

		// (a subclass's _write takes each chunk in turn, as ws's Receiver parses frames)
		if (Reflect.get(this, "_write") !== undefined) {
			this._pending.push([buffer, cb]);
			this.writeNext();

			return true;
		}

		this._chunks.push(buffer);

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

		if (callback) {
			this.once("finish", callback);
		}

		this.writeNext();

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
			this._writableState.errorEmitted = true;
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

	// Hands the next chunk to _write once the last is done, and finishes once ended and nothing's left.
	private writeNext(): void {
		if (this._writing) {
			return;
		}

		const next = this._pending.shift();

		if (next === undefined) {
			if (this._ended && !this._finishing) {
				this._finishing = true;
				queueMicrotask(() => {
					this.writableFinished = true;
					this._writableState.finished = true;
					this.emit("finish");
				});
			}

			return;
		}

		const [chunk, done] = next;
		const write = Reflect.get(this, "_write") as (chunk: Uint8Array, encoding: string, callback: WriteCallback) => void;

		this._writing = true;
		write.call(this, chunk, "buffer", (error?: Error | null) => {
			this._writing = false;

			if (error !== undefined && error !== null) {
				this._writableState.errorEmitted = true;
				this.emit("error", error);
			}

			done?.(error);
			this.writeNext();
		});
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

	public override write(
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

	public override write(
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

	public override end(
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
(Stream as unknown as Record<string, unknown>)["Readable"] = Readable;
(Stream as unknown as Record<string, unknown>)["Writable"] = Writable;
(Stream as unknown as Record<string, unknown>)["Duplex"] = Duplex;
(Stream as unknown as Record<string, unknown>)["Transform"] = Transform;
(Stream as unknown as Record<string, unknown>)["PassThrough"] = PassThrough;
(Stream as unknown as Record<string, unknown>)["Stream"] = Stream;
// Also expose Readable.from on Stream for compatibility
// eslint-disable-next-line ts/unbound-method -- Readable.from doesn't use `this`
(Stream as unknown as Record<string, unknown>)["from"] = Readable.from;

// stream/promises: stubs until a run calls one, as a pipeline that resolved without piping would say it had.
export const promises = {
	"pipeline": async (..._streams: unknown[]): Promise<void> => Promise.reject(new Error("Not yet implemented.")),
	"finished": async (_stream: unknown): Promise<void> => Promise.reject(new Error("Not yet implemented."))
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

// Node's Buffer: in the editor's bundle, the one util's polyfillNode injects, unenv's, which is feross/buffer, Node's
// code ported to the browser (as `pre-cut` had it); under Node, Node's own.
const nodeBuffer = Buffer;

if (typeof globalThis.Buffer === "undefined") {
	(globalThis as unknown as Record<string, unknown>)["Buffer"] = nodeBuffer;
}

export { nodeBuffer as Buffer };

// A stream's whole content, a Node one or a web one, as stream/consumers reads it.
async function whole(stream: AsyncIterable<unknown>): Promise<Buffer> {
	const chunks: Buffer[] = [];

	for await (const chunk of stream) {
		chunks.push(typeof chunk === "string"
			? nodeBuffer.from(chunk)
			: nodeBuffer.from(chunk as Uint8Array));
	}

	return nodeBuffer.concat(chunks);
}

// stream/consumers
export const consumers = {
	"buffer": whole,
	"arrayBuffer": async (stream: AsyncIterable<unknown>): Promise<ArrayBuffer> => {
		const read = await whole(stream);

		return read.buffer.slice(read.byteOffset, read.byteOffset + read.byteLength) as ArrayBuffer;
	},
	"text": async (stream: AsyncIterable<unknown>): Promise<string> => (await whole(stream)).toString("utf8"),
	"json": async (stream: AsyncIterable<unknown>): Promise<unknown> => JSON.parse((await whole(stream)).toString("utf8")),
	"blob": async (stream: AsyncIterable<unknown>): Promise<Blob> => new Blob([
		new Uint8Array(await whole(stream))
	])
};

// Add remaining properties to Stream for require('stream') compatibility
(Stream as unknown as Record<string, unknown>)["pipeline"] = pipeline;
(Stream as unknown as Record<string, unknown>)["finished"] = finished;
(Stream as unknown as Record<string, unknown>)["promises"] = promises;

// Export Stream as default so `require('stream')` returns Stream class
// which can be extended and also has all stream types as properties
export default Stream;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A body read with for await is every chunk pushed, in order, however they come.
	const body = new Readable();
	const read: string[] = [];

	body.push("{\"jsonrpc\":");
	setTimeout(function() {
		body.push("\"2.0\"}");
		body.push(null);
	}, 0);

	for await (const chunk of body) {
		read.push((chunk as Buffer).toString());
	}

	assert.equal(read.join(""), "{\"jsonrpc\":\"2.0\"}");

	// A stream resumed flows after what's attached in the same turn, as Node's does: a server that drains a request with
	// request.resume().on("end", …) still hears it end.
	const drained = new Readable();

	drained.push("code=github-code");
	drained.push(null);

	const ended = await new Promise<string>(function(resolve) {
		drained.resume().on("end", () => {
			resolve("ended");
		});
	});

	assert.equal(ended, "ended");

	// A subclass's _read gives what's heard, a piece each time it's asked, as readdirp's does for Vite's watcher.
	class Names extends Readable {
		private readonly names = ["a.js", "b.js", "c.js"];

		public async _read(): Promise<void> {
			await Promise.resolve();
			this.push((this.names.shift() ?? null) as string | null);
		}
	}

	const names: string[] = [];

	for await (const name of new Names({ "objectMode": true })) {
		names.push(String(name));
	}

	assert.deepEqual(names, ["a.js", "b.js", "c.js"]);

	// One with an encoding gives strings, as a program that trims what it reads expects.
	const encoded = new Readable();

	encoded.setEncoding("utf8");
	encoded.push("one\n");
	assert.equal(encoded.read(), "one\n");

	// One read with read(), as ESLint reads its stdin, has what was pushed before it listened and after, then its end.
	const stdin = new Readable();

	stdin.push("var x = 1;");

	const text = await new Promise<string>(function(resolve) {
		let content = "";

		stdin.on("readable", function() {
			for (let chunk = stdin.read(); chunk !== null; chunk = stdin.read()) {
				content += String(chunk);
			}
		}).on("end", () => {
			resolve(content);
		});
		stdin.push(" export const y = x;");
		stdin.push(null);
	});

	assert.equal(text, "var x = 1; export const y = x;");

	// stream/consumers reads a Node stream and a web one as Node's does.
	const node = await import("node:stream/consumers");
	const streams = () => {
		const piped = new Readable();

		piped.push("{\"said\": \"");
		piped.push(nodeBuffer.from("héllo\"}"));
		piped.push(null);

		return [
			piped,
			new Blob(["{\"said\": \"héllo\"}"]).stream()
		];
	};

	for (const [index, stream] of streams().entries()) {
		assert.deepEqual(await consumers.json(stream as AsyncIterable<unknown>), await node.json(streams()[index] as never));
	}

	assert.equal(await consumers.text(streams()[1] as AsyncIterable<unknown>), await node.text(streams()[1] as never));
	assert.equal((await consumers.arrayBuffer(streams()[0] as AsyncIterable<unknown>)).byteLength, 18);
}
