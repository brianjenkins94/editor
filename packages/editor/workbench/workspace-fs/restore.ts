import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";

const RETIRED = new Set(["/workspace/ata-ambient.d.ts"]);

// (past this a file is put back last: a repository's own are smaller, and a build's output or a trace isn't)
const LARGE_BYTES = 1024 * 1024;

const outOfRoom = (error: unknown): boolean => (error as { "code"?: string }).code === "ENOSPC";

// The workspace as this browser kept it, put back in its store. What was kept can be more than the store holds, since
// what's deleted as it's written is room again there: the large files go last, the smallest of them first, while they
// leave a tenth of `room` to work in, and what doesn't fit is left out, named, and still kept.
export function restorePersisted(persisted: [string, Uint8Array | null][], folders: Set<string>, mkdir: (path: string) => void, create: (path: string, contents: Uint8Array) => void, room = Number.POSITIVE_INFINITY): { "restored": number; "tombstoned": number; "retired": string[]; "leftOut": string[] } {
	const made = new Set(folders);
	const retired: string[] = [];
	const leftOut: string[] = [];
	const large: [string, Uint8Array][] = [];
	let restored = 0;
	let tombstoned = 0;
	let bytes = 0;

	function makeFolders(path: string): void {
		const missing: string[] = [];

		for (let dir = path.slice(0, path.lastIndexOf("/")); dir !== "" && !made.has(dir); dir = dir.slice(0, dir.lastIndexOf("/"))) {
			missing.push(dir);
		}

		for (const dir of missing.toReversed()) {
			mkdir(dir);
			made.add(dir);
		}
	}

	function put(path: string, contents: Uint8Array): void {
		try {
			makeFolders(path);
			create(path, contents);
			bytes += contents.length;
			restored += 1;
		} catch (error) {
			if (!outOfRoom(error)) {
				throw error;
			}

			// (made, and then its contents didn't fit)
			fs.rmSync(path, { "force": true });
			leftOut.push(path);
		}
	}

	for (const [path, contents] of persisted) {
		if (RETIRED.has(path)) {
			retired.push(path);
		} else if (contents === null) {
			try {
				fs.rmSync(path, { "recursive": true, "force": true });
				tombstoned += 1;
			} catch { /* a file stands where its folder was: already gone */ }

			for (const folder of made) {
				if (folder === path || folder.startsWith(path + "/")) {
					made.delete(folder);
				}
			}
		} else if (contents.length > LARGE_BYTES) {
			large.push([path, contents]);
		} else {
			put(path, contents);
		}
	}

	for (const [path, contents] of large.toSorted(([, one], [, other]) => one.length - other.length)) {
		if (bytes + contents.length > room * 0.9) {
			// (its folder is there to be deleted, and what's kept of it goes too)
			makeFolders(path);
			leftOut.push(path);
		} else {
			put(path, contents);
		}
	}

	return { "restored": restored, "tombstoned": tombstoned, "retired": retired, "leftOut": leftOut.toReversed() };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { vfs } = await import("@zenfs/core");
	const { sharedMount } = await import("../../shared/shared-mount");

	const MB = 1024 * 1024;

	fs.mkdirSync("/workspace");

	function reloaded(bytes: number, room: number | undefined, persisted: [string, Uint8Array | null][]) {
		vfs.mount("/workspace", sharedMount(new SharedArrayBuffer(bytes)));

		try {
			const { leftOut } = restorePersisted(persisted, new Set(["/workspace"]), (path) => {
				fs.mkdirSync(path);
			}, (path, contents) => {
				fs.writeFileSync(path, contents);
			}, room);

			return { "leftOut": leftOut, "files": persisted.map(([path]) => path).filter((path) => fs.existsSync(path)), "source": fs.readFileSync("/workspace/src/index.ts", "utf8") };
		} finally {
			vfs.umountSync("/workspace");
		}
	}

	const source = new TextEncoder().encode("export const here = true;");
	const kept: [string, Uint8Array][] = [
		["/workspace/dist/bundle.js", new Uint8Array(6 * MB)],
		["/workspace/dist/worker.js", new Uint8Array(2 * MB)],
		["/workspace/src/index.ts", source]
	];

	// A workspace kept whole comes back whole.
	assert.deepEqual(reloaded(16 * MB, 16 * MB, kept), { "leftOut": [], "files": kept.map(([path]) => path), "source": "export const here = true;" });

	// One bigger than its store still opens with its source, as a build's output once left a workspace with nothing in it:
	// the largest files are what's left out, whether they're counted past its room or the store runs out sooner.
	for (const room of [8 * MB, undefined]) {
		assert.deepEqual(reloaded(8 * MB, room, kept), {
			"leftOut": ["/workspace/dist/bundle.js"],
			"files": ["/workspace/dist/worker.js", "/workspace/src/index.ts"],
			"source": "export const here = true;"
		});
	}
}
