import { isEntry } from "@brianjenkins94/util/env";
import { configure, fs, SingleBuffer } from "@zenfs/core";

export async function mountWorkspace(buffer: SharedArrayBuffer): Promise<typeof fs> {
	await configure({
		"mounts": {
			"/workspace": { "backend": SingleBuffer, "buffer": buffer, "v2": true }
		}
	});

	return fs;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Worker } = await import("node:worker_threads");

	const buffer = new SharedArrayBuffer(1024 * 1024);
	const workspace = await mountWorkspace(buffer);

	workspace.writeFileSync("/workspace/hello.txt", "from the main thread");

	const worker = new Worker(`
		const { parentPort, workerData } = require("node:worker_threads");

		import(workerData.module).then(async function({ mountWorkspace }) {
			const workspace = await mountWorkspace(workerData.buffer);

			parentPort.postMessage(workspace.readFileSync("/workspace/hello.txt", "utf8"));
		});
	`, {
		"eval": true,
		"workerData": { "buffer": buffer, "module": import.meta.url }
	});

	assert.equal(await new Promise(function(resolve, reject) {
		worker.once("message", resolve);
		worker.once("error", reject);
	}), "from the main thread");

	await worker.terminate();
}
