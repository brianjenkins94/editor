import { isEntry } from "@brianjenkins94/util/env";

// (what says the bytes after a file's own are its time: "mtime" and three more, then the time as a float64)
const MARK = new TextEncoder().encode("\0mtime\0\u0001");
const TAIL = MARK.length + Float64Array.BYTES_PER_ELEMENT;

// A file's bytes as this browser keeps them, with when it last changed: the time is in the same buffer, past the bytes, as
// IndexedDB keeps a view's whole buffer. So one record holds both, saved together, and what reads only the bytes, as an
// older editor does, reads the same file.
export function withTime(contents: Uint8Array, mtimeMs: number): Uint8Array {
	const whole = new Uint8Array(contents.length + TAIL);

	whole.set(contents);
	whole.set(MARK, contents.length);
	new DataView(whole.buffer).setFloat64(contents.length + MARK.length, mtimeMs, true);

	return whole.subarray(0, contents.length);
}

export function timeKept(contents: Uint8Array): number | undefined {
	const at = contents.byteOffset + contents.length;

	if (contents.buffer.byteLength !== at + TAIL || !new Uint8Array(contents.buffer, at, MARK.length).every((byte, index) => byte === MARK[index])) {
		return undefined;
	}

	return new DataView(contents.buffer).getFloat64(at + MARK.length, true);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const contents = new TextEncoder().encode("export {};");
	// (as IndexedDB keeps it)
	const kept = structuredClone(withTime(contents, 1798145528948.25));

	assert.deepEqual([...kept], [...contents]);
	assert.equal(timeKept(kept), 1798145528948.25);
	assert.equal(timeKept(structuredClone(withTime(new Uint8Array(0), 1))), 1);

	// One kept before times were has none.
	assert.equal(timeKept(contents), undefined);
	assert.equal(timeKept(new Uint8Array(new ArrayBuffer(64), 0, 8)), undefined);
}
