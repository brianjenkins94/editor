import { isEntry } from "@brianjenkins94/util/env";

// (the buffer's first words: where the next record goes, and whether one didn't fit)
const END = 0;
const FULL = 1;
const HEADER = 16;

// (a record's words: its size, whether it's written whole, then its key's length and its bytes')
const RECORD = 16;

const GROWS_BY = 16 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// What the session's runs share (D-7): a log of records in one shared buffer, each a key and its bytes, appended and
// never moved, so every realm that holds the buffer reads the same bytes, and appends without a lock. A record that
// doesn't fit is kept in this realm's memory instead, and the store says it's full, so the page makes another. A buffer
// that can grow does as it fills, so a page has set aside only what it uses.
export class Store {
	public readonly "buffer": SharedArrayBuffer;
	private readonly "words": Int32Array;
	private readonly "bytes": Uint8Array;
	private readonly "found" = new Map<string, Uint8Array>();
	private readonly "unwritten" = new Set<number>();
	private "scanned" = HEADER;

	public constructor(buffer: SharedArrayBuffer) {
		this.buffer = buffer;
		this.words = new Int32Array(buffer);
		this.bytes = new Uint8Array(buffer);
		Atomics.compareExchange(this.words, END, 0, HEADER);
	}

	public get full(): boolean {
		return Atomics.load(this.words, FULL) === 1;
	}

	// (a view of the shared buffer, which a browser's TextDecoder won't read: copy it first)
	public get(key: string): Uint8Array | undefined {
		if (!this.found.has(key)) {
			this.scan();
		}

		return this.found.get(key);
	}

	public has(key: string): boolean {
		return this.get(key) !== undefined;
	}

	public put(key: string, data: Uint8Array): void {
		const name = encoder.encode(key);
		const size = Math.ceil((RECORD + name.length + data.length) / 8) * 8;
		let at: number;

		do {
			at = Atomics.load(this.words, END);

			if (at + size > this.buffer.maxByteLength) {
				Atomics.store(this.words, FULL, 1);
				this.found.set(key, data);

				return;
			}
		} while (Atomics.compareExchange(this.words, END, at, at + size) !== at);

		this.growTo(at + size);

		const word = at / 4;

		Atomics.store(this.words, word, size);
		this.words[word + 2] = name.length;
		this.words[word + 3] = data.length;
		this.bytes.set(name, at + RECORD);
		this.bytes.set(data, at + RECORD + name.length);
		Atomics.store(this.words, word + 1, 1);
		// (a look for it could end before it, at one another realm has only just taken its place for)
		this.found.set(key, this.bytes.subarray(at + RECORD + name.length, at + RECORD + name.length + data.length));
	}

	public getText(key: string): string | undefined {
		const data = this.get(key);

		return data === undefined
			? undefined
			: decoder.decode(data.slice());
	}

	public putText(key: string, text: string): void {
		this.put(key, encoder.encode(text));
	}

	private growTo(end: number): void {
		while (this.buffer.byteLength < end) {
			try {
				this.buffer.grow(Math.min(this.buffer.maxByteLength, Math.ceil(end / GROWS_BY) * GROWS_BY));
			} catch (error) {
				// (another realm grew it further first, and it can't shrink)
				if (this.buffer.byteLength < end) {
					throw error;
				}
			}
		}
	}

	// The records appended since this realm last looked, and those it found half written then. (one whose size isn't
	// written yet ends the look: its writer has only just taken its place)
	private scan(): void {
		for (const at of this.unwritten) {
			if (this.index(at)) {
				this.unwritten.delete(at);
			}
		}

		const end = Math.min(Atomics.load(this.words, END), this.buffer.byteLength);

		while (this.scanned < end) {
			const size = Atomics.load(this.words, this.scanned / 4);

			if (size === 0) {
				break;
			}

			if (!this.index(this.scanned)) {
				this.unwritten.add(this.scanned);
			}

			this.scanned += size;
		}
	}

	private index(at: number): boolean {
		const word = at / 4;

		if (Atomics.load(this.words, word + 1) !== 1) {
			return false;
		}

		const nameLength = this.words[word + 2];
		const key = decoder.decode(this.bytes.slice(at + RECORD, at + RECORD + nameLength));

		if (!this.found.has(key)) {
			this.found.set(key, this.bytes.subarray(at + RECORD + nameLength, at + RECORD + nameLength + this.words[word + 3]));
		}

		return true;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const buffer = new SharedArrayBuffer(1024);
	const page = new Store(buffer);
	const run = new Store(buffer);

	// What one realm appends, another holding the same buffer reads, a run after it included.
	page.putText("compiled:/node_modules/ms/index.js|1x2y", "module.exports = 1;");
	assert.equal(run.getText("compiled:/node_modules/ms/index.js|1x2y"), "module.exports = 1;");
	assert.equal(new Store(buffer).getText("compiled:/node_modules/ms/index.js|1x2y"), "module.exports = 1;");
	assert.equal(run.get("tar:ms@2.1.3"), undefined);
	run.put("tar:ms@2.1.3", new Uint8Array([1, 2, 3]));
	assert.deepEqual([
		...page.get("tar:ms@2.1.3")
	], [1, 2, 3]);
	assert.equal(page.full, false);

	// One that doesn't fit is kept by the realm that has it, and the store is full for every realm.
	run.put("tar:typescript@5.9.3", new Uint8Array(2048));
	assert.equal(run.get("tar:typescript@5.9.3").length, 2048);
	assert.equal(page.get("tar:typescript@5.9.3"), undefined);
	assert.equal(page.full, true);

	// One that can grow holds what was put in it before and after it grew, for every realm.
	const growing = new SharedArrayBuffer(1024, { "maxByteLength": 64 * 1024 * 1024 });
	const [first, second] = [new Store(growing), new Store(growing)];

	first.putText("before", "it grew");
	assert.equal(second.getText("before"), "it grew");
	second.put("tar:typescript@5.9.3", new Uint8Array(20 * 1024 * 1024).fill(7));
	first.putText("after", "it grew");
	assert.equal(first.get("tar:typescript@5.9.3").at(-1), 7);
	assert.equal(second.getText("after"), "it grew");
	assert.equal(second.getText("before"), "it grew");
	assert.ok(growing.byteLength < growing.maxByteLength);
	assert.equal(first.full, false);

	// What a realm put is there for it at once, though another has taken a place before it and written nothing there yet.
	Atomics.add(new Int32Array(growing), END, 64);
	first.putText("file:rolldown@1.5.1/dist/index.mjs", "export {};");
	assert.equal(first.getText("file:rolldown@1.5.1/dist/index.mjs"), "export {};");
}
