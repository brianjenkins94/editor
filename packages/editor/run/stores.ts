import type { Started } from "./worker";
import { mounts, resolveMountConfigSync, SingleBuffer, vfs } from "@zenfs/core";

type Stores = Pick<Started, "store" | "tmp">;

const STORE_BYTES = 256 * 1024 * 1024;
const TMP_BYTES = 64 * 1024 * 1024;
const LEAST_ROOM = 0.5;

let shared: Stores | undefined;

// What the session's runs share (D-7), and their /tmp, made as the first starts or as the terminal first reaches /tmp,
// which is mounted here too: what a program writes there, the terminal's commands read.
export function sharedStores(): Stores {
	if (shared === undefined) {
		shared = {
			"store": new SharedArrayBuffer(STORE_BYTES),
			"tmp": new SharedArrayBuffer(TMP_BYTES)
		};

		if (mounts.has("/tmp")) {
			vfs.umount("/tmp");
		}

		vfs.mount("/tmp", resolveMountConfigSync({ "backend": SingleBuffer, "buffer": shared.tmp }));
	}

	return shared;
}

// They're made again once a run leaves less than half of either, or ran out (ENOSPC), unless another run has made them
// again already: the packages the store kept are fetched again as runs need them, which beats a run that can't install
// one. A run alone can take more than a quarter: site's gate.ts installs viem.
export function renewIfFull(used: Stores, { room = 1, error }: { "room"?: number; "error"?: string } = {}): void {
	if ((room < LEAST_ROOM || error?.includes("ENOSPC") === true) && shared === used) {
		shared = undefined;
	}
}
