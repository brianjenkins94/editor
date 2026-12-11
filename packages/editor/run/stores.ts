import type { Wanted } from "./install";
import type { Fetching, Started } from "./worker";
import { defaultContext, resolveMountConfigSync, SingleBuffer, vfs } from "@zenfs/core";
import { tarball } from "../workbench/tarballs";
import { Store, tarKey } from "./store";

type Stores = Pick<Started, "store" | "tmp">;

// (a lint with this repository's ESLint config fills about 380 MB of it: 162 MB of tarballs, 98 MB of compiled code
// and 117 MB of the files it read)
const STORE_BYTES = 512 * 1024 * 1024;
const TMP_BYTES = 64 * 1024 * 1024;
const LEAST_ROOM = 0.5;

let shared: Stores | undefined;
let store: Store | undefined;

// What the session's runs share (D-7), and their /tmp, made as the first starts or as the terminal first reaches /tmp,
// which is mounted here too: what a program writes there, the terminal's commands read. A run's packages are fetched
// into the store from here.
export function sharedStores(): Stores {
	if (shared === undefined) {
		shared = {
			"store": new SharedArrayBuffer(STORE_BYTES),
			"tmp": new SharedArrayBuffer(TMP_BYTES)
		};
		store = new Store(shared.store);

		if (defaultContext.mounts.has("/tmp")) {
			vfs.umountSync("/tmp");
		}

		vfs.mount("/tmp", resolveMountConfigSync({ "backend": SingleBuffer, "buffer": shared.tmp }));
	}

	return shared;
}

// A run's packages, fetched at once into the store while it waits, as it can't fetch more than one at a time itself
// (run/install.ts).
async function fetchInto(into: Store, wanted: Wanted[]): Promise<void> {
	await Promise.all(wanted.map(async function({ name, version, "tarball": resolved }) {
		const bytes = await tarball(name, version, resolved).catch(() => undefined);

		// (one that couldn't be fetched, the run fetches as it's required, and says why it couldn't)
		if (bytes !== undefined) {
			into.put(tarKey(name, version), bytes);
		}
	}));
}

// They're made again once an append to the store didn't fit, or a run leaves less than half of /tmp or ran out of it
// (ENOSPC), unless another run has made them again already: the packages the store kept are fetched again as runs need
// them, which beats a run that can't install one.
export function renewIfFull(used: Stores, { room = 1, error }: { "room"?: number; "error"?: string } = {}): void {
	if ((room < LEAST_ROOM || error?.includes("ENOSPC") === true || new Store(used.store).full) && shared === used) {
		shared = undefined;
		store = undefined;
	}
}

// A worker's ask for a package's tree, fetched, and the worker woken as it's done, one that failed too: it fetches what
// isn't in the store itself.
export function fetchFor({ fetch, done }: Fetching): void {
	void fetchInto(store ?? new Store(sharedStores().store), fetch).finally(function() {
		const word = new Int32Array(done);

		Atomics.store(word, 0, 1);
		Atomics.notify(word, 0);
	});
}
