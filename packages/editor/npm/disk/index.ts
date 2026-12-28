import type { Wanted } from "../install";

// (the channel's words: who holds it, where the ask is, and the answer's chunk and whole lengths; then its bytes)
const LOCK = 0;
export const STATE = 1;
export const LENGTH = 2;
export const TOTAL = 3;
export const DATA = 16;
export const CHUNK = 8 * 1024 * 1024;
export const CHANNEL_BYTES = DATA + CHUNK;

const IDLE = 0;
export const ASKED = 1;
export const ANSWERED = 2;

// What a realm asks the reader: a package's listing, or from where in one of its files.
export type Asked = (Wanted & { "path"?: string; "from": number }) | Ready;

// What a realm asks of a package's code made ready to run, which the store has: to put there what's kept on disk of it
// (`of`), or to keep there what the realm has just made, by its key in the store.
export interface Ready { "of": string; "keep"?: string }

// (a package's name as a file's: a scope's slash isn't one)
export const keyOf = (name: string, version: string): string => `${name.replace("/", "+")}@${version}`;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// The packages a realm installs, as its require reads them: each one's files, listed as `path\toffset\tsize` lines.
export interface Packages {
	listing(want: Wanted): string;
	read(want: Wanted, path: string): Uint8Array;
	ready(code: Ready): void;
}

// The packages runs share, unpacked on disk (OPFS) by the reader worker the page starts, and read from there by a realm
// that can't wait on a promise, as a require can't: it asks over a shared buffer and sleeps until the reader answers,
// a chunk at a time. A package is unpacked once, for every realm and every session after, and no realm keeps it.
export class Disk implements Packages {
	private readonly "words": Int32Array;
	private readonly "bytes": Uint8Array;

	public constructor(channel: SharedArrayBuffer) {
		this.words = new Int32Array(channel);
		this.bytes = new Uint8Array(channel);
	}

	public listing(want: Wanted): string {
		return decoder.decode(this.ask(want));
	}

	public read(want: Wanted, path: string): Uint8Array {
		return this.ask({ ...want, "path": path });
	}

	public ready(code: Ready): void {
		this.ask(code);
	}

	private ask(asked: Ready | (Wanted & { "path"?: string })): Uint8Array {
		while (Atomics.compareExchange(this.words, LOCK, 0, 1) !== 0) {
			Atomics.wait(this.words, LOCK, 1);
		}

		try {
			let answer: Uint8Array | undefined;
			let from = 0;

			do {
				const told = encoder.encode(JSON.stringify({ ...asked, "from": from }));

				this.bytes.set(told, DATA);
				this.words[LENGTH] = told.length;
				Atomics.store(this.words, STATE, ASKED);
				Atomics.notify(this.words, STATE);

				while (Atomics.load(this.words, STATE) === ASKED) {
					Atomics.wait(this.words, STATE, ASKED);
				}

				const length = this.words[LENGTH];
				const total = this.words[TOTAL];

				Atomics.store(this.words, STATE, IDLE);

				if (total < 0) {
					throw new Error(decoder.decode(this.bytes.slice(DATA, DATA + length)));
				}

				answer ??= new Uint8Array(total);
				answer.set(this.bytes.subarray(DATA, DATA + length), from);
				from += length;
			} while (from < answer.length);

			return answer;
		} finally {
			Atomics.store(this.words, LOCK, 0);
			Atomics.notify(this.words, LOCK, 1);
		}
	}
}
