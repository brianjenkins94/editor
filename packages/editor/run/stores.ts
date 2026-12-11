import type { Wanted } from "./install";
import type { Fetching, Started } from "./worker";
import { defaultContext, fs, resolveMountConfigSync, SingleBuffer, vfs } from "@zenfs/core";
import { tarball } from "../workbench/tarballs";

type Stores = Pick<Started, "store" | "tmp">;

const STORE_BYTES = 256 * 1024 * 1024;
const TMP_BYTES = 64 * 1024 * 1024;
const LEAST_ROOM = 0.5;

let shared: Stores | undefined;

// What the session's runs share (D-7), and their /tmp, made as the first starts or as the terminal first reaches /tmp,
// which are mounted here too: what a program writes there, the terminal's commands read, and a run's packages are
// fetched into the store from here.
export function sharedStores(): Stores {
	if (shared === undefined) {
		shared = {
			"store": new SharedArrayBuffer(STORE_BYTES),
			"tmp": new SharedArrayBuffer(TMP_BYTES)
		};

		for (const [mount, buffer] of [
			["/store", shared.store],
			["/tmp", shared.tmp]
		] as const) {
			if (defaultContext.mounts.has(mount)) {
				vfs.umountSync(mount);
			}

			vfs.mount(mount, resolveMountConfigSync({ "backend": SingleBuffer, "buffer": buffer }));
		}
	}

	return shared;
}

// A run's packages, fetched at once into the store while it waits, as it can't fetch more than one at a time itself
// (run/install.ts).
async function fetchInto(wanted: Wanted[]): Promise<void> {
	await Promise.all(wanted.map(async function({ name, version, "tarball": resolved }) {
		const at = `/store/${name}@${version}.tgz`;

		const bytes = await tarball(name, version, resolved).catch(() => undefined);

		// (one that couldn't be fetched, the run fetches as it's required, and says why it couldn't)
		if (bytes !== undefined) {
			fs.mkdirSync(at.slice(0, at.lastIndexOf("/")), { "recursive": true });
			fs.writeFileSync(`${at}.part`, bytes);
			fs.renameSync(`${at}.part`, at);
		}
	}));
}

// They're made again once a run leaves less than half of either, or ran out (ENOSPC), unless another run has made them
// again already: the packages the store kept are fetched again as runs need them, which beats a run that can't install
// one. A run alone can take more than a quarter: site's gate.ts installs viem.
export function renewIfFull(used: Stores, { room = 1, error }: { "room"?: number; "error"?: string } = {}): void {
	if ((room < LEAST_ROOM || error?.includes("ENOSPC") === true) && shared === used) {
		shared = undefined;
	}
}

// A worker's ask for a package's tree, fetched, and the worker woken as it's done, a write that failed too: it fetches
// what isn't in the store itself.
export function fetchFor({ fetch, done }: Fetching): void {
	void fetchInto(fetch).finally(function() {
		const word = new Int32Array(done);

		Atomics.store(word, 0, 1);
		Atomics.notify(word, 0);
	});
}
