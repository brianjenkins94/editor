import { isEntry } from "@brianjenkins94/util/env";
import { resolveMountConfigSync, SingleBuffer } from "@zenfs/core";

interface Writing {
	"store": DataView;
	"spareHead": number;
	"spareCount": number;
	"spareFloor": number;
	"recycled": number[];
	"retired": [offset: number, size: number][];
	"allocate": (size: number) => number;
	"free": (block: number) => void;
	"pushSpare": (block: number) => void;
	"appendPending": (offset: number, size: number) => void;
	"commit": (to: unknown) => void;
	"byOffset": { "floor": (offset: number) => [offset: number, size: number] | undefined };
}

type FileSystem = ReturnType<typeof resolveMountConfigSync>;

interface SharedStore extends DataView<SharedArrayBuffer> {
	"snapshot": () => Disposable;
	"usage": () => { "freeSpace": number };
	"write": (change: (transaction: Writing) => void) => void;
}

const mended = new WeakSet<Writing>();

// WORKAROUND: ZenFS keeps the blocks a write may take in lists, each a block itself. A write that takes the last from the
// newest list, then gives one back, put a new list over the empty one, which was never reached again: about 0.5 MB in 9 s
// of writing while others read. The empty one is given back first. (its class is taken from a write: what ZenFS exports
// doesn't have it, and its own file is another copy where Vite serves ZenFS bundled)
function mend(store: SharedStore): void {
	let writing: Writing;

	store.write((transaction) => { writing = Object.getPrototypeOf(transaction) as Writing; });

	if (mended.has(writing)) {
		return;
	}

	mended.add(writing);

	const { allocate, pushSpare, commit } = writing;

	// (ZenFS says "sbfs: no free extent is large enough")
	writing.allocate = function(this: Writing, size) {
		try {
			return allocate.call(this, size);
		} catch (error) {
			if ((error as { "code"?: string }).code === "ENOSPC") {
				(error as Error).message = `There's no room for this in the ${String(Math.round(this.store.byteLength / 1024 / 1024))} MB here. Delete what can be made again, like a build's output.`;
			}

			throw error;
		}
	};

	writing.pushSpare = function(this: Writing, block) {
		while (this.spareHead !== 0 && this.spareCount === 0 && this.spareFloor > 0) {
			const next = this.store.getUint32(this.spareHead, true);

			this.free(this.spareHead);
			this.spareHead = next;
			this.spareCount = next === 0
				? 0
				: this.store.getUint32(next + 4, true);
			this.spareFloor = this.spareCount;
		}

		pushSpare.call(this, block);
	};

	// (what's given back as a write is committed is part of it, as what it gave back before is)
	writing.commit = function(this: Writing, to) {
		while (this.retired.length > 0 || this.recycled.length > 0) {
			const { retired } = this;

			this.retired = [];

			for (const [offset, size] of retired) {
				this.appendPending(offset, size);
			}

			const { recycled } = this;

			this.recycled = [];

			for (const block of recycled) {
				this.pushSpare(block);
			}
		}

		commit.call(this, to);
	};
}

// A file system in shared memory, as each realm that holds the buffer mounts it. Its reads keep no access time: ZenFS
// writes a file's whole inode back with one, its size as the reader opened it, so a file another realm was writing then
// would come out as long as it was when it was opened: empty, if it was new.
export function sharedMount(buffer: SharedArrayBuffer): FileSystem {
	const mounted = resolveMountConfigSync({ "backend": SingleBuffer, "buffer": buffer });

	mounted.attributes.set("no_atime", undefined);
	mend((mounted as unknown as { "store": SharedStore }).store);

	return mounted;
}

// What's in a mounted buffer: all of it up to the free space at its end. (asked of the store, as reading a buffer to find
// where it's empty takes RAM for all of it, 512 MB for the workspace's, and half a second. Of the mount there is, as
// making another reads every file's inode)
export function writtenIn(mounted: FileSystem): Uint8Array<SharedArrayBuffer> {
	const { store } = mounted as unknown as { "store": SharedStore };
	let end = store.byteLength;

	store.write(({ byOffset }) => {
		const [offset, size] = byOffset.floor(end) ?? [end, 0];

		if (offset + size === end) {
			end = offset;
		}
	});

	return new Uint8Array(store.buffer, store.byteOffset, end);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { once } = await import("node:events");
	const { Worker } = await import("node:worker_threads");
	const { fs, vfs } = await import("@zenfs/core");

	const buffer = new SharedArrayBuffer(1024 * 1024);

	fs.mkdirSync("/host");
	vfs.mount("/host", sharedMount(buffer));
	fs.writeFileSync("/host/bundle.mjs", "");

	// A file a run's worker is writing is whole after this realm, which opened it empty, has read it. (a thread: a realm
	// keeps one record of a file however many times it's mounted there)
	const reading = fs.openSync("/host/bundle.mjs", "r");
	const run = new Worker(`
		const { parentPort, workerData } = require("node:worker_threads");

		import(workerData.zenfs).then(function({ fs, resolveMountConfigSync, SingleBuffer, vfs }) {
			fs.mkdirSync("/run");
			vfs.mount("/run", resolveMountConfigSync({ "backend": SingleBuffer, "buffer": workerData.buffer }));
			fs.writeFileSync("/run/bundle.mjs", "export const bundled = true;");
			parentPort.postMessage("written");
		});
	`, {
		"eval": true,
		"workerData": {
			"buffer": buffer,
			"zenfs": import.meta.resolve("@zenfs/core")
		}
	});

	await once(run, "message");
	await run.terminate();
	fs.readSync(reading, new Uint8Array(1), 0, 1, 0);
	fs.closeSync(reading);
	assert.equal(fs.readFileSync("/host/bundle.mjs", "utf8"), "export const bundled = true;");

	// What's free is what isn't in a file, however much is written while others read. (a reader holds what it reads until
	// it's done, so what a write lets go waits for it)
	const shared = sharedMount(new SharedArrayBuffer(4 * 1024 * 1024));
	const { store } = shared as unknown as { "store": SharedStore };

	vfs.mount("/written", shared);

	const write = (size: number): void => {
		for (let file = 0; file < 20; file += 1) {
			fs.writeFileSync(`/written/${String(file)}`, "x".repeat(size + file * 100));
		}
	};

	const free = (): number => {
		write(1000);
		write(1000);

		return store.usage().freeSpace;
	};

	const before = free();

	for (let round = 0; round < 60; round += 1) {
		using _reading = store.snapshot();

		write(200 + ((round * 977) % 5000));
	}

	assert.ok(before - free() < 5 * 4096, `${String(before - free())} bytes are gone`);

	// What's written is all a copy needs: every file is in it, and most of an all but empty buffer isn't.
	const whole = sharedMount(new SharedArrayBuffer(4 * 1024 * 1024));

	vfs.mount("/whole", whole);
	fs.writeFileSync("/whole/let-go", new Uint8Array(1024 * 1024));

	for (let file = 0; file < 50; file += 1) {
		fs.writeFileSync(`/whole/${String(file)}`, "x".repeat(file * 100));
	}

	fs.rmSync("/whole/let-go");

	const copied = new SharedArrayBuffer(4 * 1024 * 1024);
	const written = writtenIn(whole);

	new Uint8Array(copied).set(written);
	vfs.umountSync("/whole");
	vfs.mount("/copied", sharedMount(copied));
	assert.ok(written.length < 2 * 1024 * 1024, `${String(written.length)} bytes are written`);
	assert.equal(fs.readdirSync("/copied").length, 50);

	for (let file = 0; file < 50; file += 1) {
		assert.equal(fs.readFileSync(`/copied/${String(file)}`, "utf8").length, file * 100);
	}

	fs.writeFileSync("/copied/after", new Uint8Array(1024 * 1024));

	// A write there's no room for says so, and what to do: here, room enough in all, but in pieces too small for it.
	vfs.mount("/pieces", sharedMount(new SharedArrayBuffer(4 * 1024 * 1024)));

	const pieces = Array.from({ "length": 48 }, (_, piece) => `/pieces/${String(piece)}`);

	pieces.forEach((piece) => { fs.writeFileSync(piece, new Uint8Array(64 * 1024)); });
	pieces.filter((_, piece) => piece % 2 === 0).forEach((piece) => { fs.rmSync(piece); });
	assert.throws(() => { fs.writeFileSync("/pieces/large", new Uint8Array(1536 * 1024)); }, { "code": "ENOSPC", "message": /no room for this in the 4 MB here/u });
}
