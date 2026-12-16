import { isEntry } from "@brianjenkins94/util/env";
import { resolveMountConfigSync, SingleBuffer } from "@zenfs/core";

// A file system in shared memory, as each realm that holds the buffer mounts it. Its reads keep no access time: ZenFS
// writes a file's whole inode back with one, its size as the reader opened it, so a file another realm was writing then
// would come out as long as it was when it was opened: empty, if it was new.
export function sharedMount(buffer: SharedArrayBuffer): ReturnType<typeof resolveMountConfigSync> {
	const mounted = resolveMountConfigSync({ "backend": SingleBuffer, "buffer": buffer });

	mounted.attributes.set("no_atime", undefined);

	return mounted;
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
}
