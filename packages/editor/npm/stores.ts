import type { Answer, Told } from "./disk/worker";
import type { Wanted } from "./install";
import type { Fetching, Started } from "../run/worker";
import { defaultContext, vfs } from "@zenfs/core";
import { growingMemory, sharedMount } from "../shared/shared-mount";
import { watchWorkspaceStore } from "../shared/workspace-changes";
import { CHANNEL_BYTES } from "./disk";
import { Store } from "./store";

type Stores = Pick<Started, "store" | "tmp" | "disk">;

// (a lint with this repository's ESLint config fills about 215 MB of it: 98 MB of compiled code and 117 MB of the files
// it read)
const STORE_BYTES = 256 * 1024 * 1024;
const STORE_STARTS_AT = 1024 * 1024;
const TMP_BYTES = 64 * 1024 * 1024;
const LEAST_ROOM = 0.5;

let shared: Stores | undefined;

let reader: { "worker": Worker; "channel": SharedArrayBuffer; "waiting": Map<number, (answer: Answer) => void>; "next": number } | undefined;

// The worker that unpacks the packages runs and the workbench need onto disk, and reads them back (./disk), started
// once: every realm asks it over the one channel, taking turns.
function packagesReader(): typeof reader {
	if (reader === undefined) {
		const worker = new Worker(new URL("./disk/worker.ts", import.meta.url), { "type": "module", "name": "packages" });
		const started = {
			"worker": worker,
			"channel": new SharedArrayBuffer(CHANNEL_BYTES),
			"waiting": new Map<number, (answer: Answer) => void>(),
			"next": 0
		};

		worker.addEventListener("message", function(event: MessageEvent) {
			const answer = event.data as Answer;
			const waiting = started.waiting.get(answer.id);

			started.waiting.delete(answer.id);
			waiting?.(answer);
		});
		worker.postMessage({ "serve": started.channel } satisfies Told);
		reader = started;
	}

	return reader;
}

// A channel of its own to the reader, for a realm that can be stopped as it asks: stopped holding the runs' channel, it'd
// keep every run waiting.
export function packagesChannel(): SharedArrayBuffer {
	const channel = new SharedArrayBuffer(CHANNEL_BYTES);

	packagesReader().worker.postMessage({ "serve": channel } satisfies Told);

	return channel;
}

function ask(told: { "list": Wanted[] } | { "prefetch": Wanted[] } | { "read": Wanted & { "path": string } }): Promise<Answer> {
	const { worker, waiting } = packagesReader();
	const id = reader.next;

	reader.next += 1;

	return new Promise(function(resolve) {
		waiting.set(id, resolve);
		worker.postMessage({ ...told, "id": id });
	});
}

// A package's file, from disk, unpacked there first if it isn't yet.
export async function packageFile(want: Wanted, path: string): Promise<Uint8Array> {
	const answer = await ask({
		"read": { ...want, "path": path }
	});

	if ("error" in answer) {
		throw new Error(answer.error);
	}

	return (answer as { "bytes": Uint8Array }).bytes;
}

// Packages' listings, each `path\toffset\tsize` lines, or undefined for one that couldn't be fetched.
export async function packageListings(wanted: Wanted[]): Promise<(string | undefined)[]> {
	const answer = await ask({ "list": wanted });

	return "listings" in answer
		? answer.listings
		: wanted.map(() => undefined);
}

// What the session's runs share (D-7), and their /tmp, made as the first starts or as the terminal first reaches /tmp,
// which is mounted here too: what a program writes there, the terminal's commands read. Their packages are on disk.
export function sharedStores(): Stores {
	if (shared === undefined) {
		shared = {
			"store": new SharedArrayBuffer(STORE_STARTS_AT, { "maxByteLength": STORE_BYTES }),
			"tmp": growingMemory(TMP_BYTES),
			"disk": packagesReader().channel
		};

		packagesReader().worker.postMessage({ "store": shared.store } satisfies Told);

		if (defaultContext.mounts.has("/tmp")) {
			vfs.umountSync("/tmp");
		}

		const mounted = sharedMount(shared.tmp);

		watchWorkspaceStore(mounted, "/tmp", () => undefined);
		vfs.mount("/tmp", mounted);
	}

	return shared;
}

// The buffers the stores hold now, none made for them: the memory gauge counts them on a line of their own.
export function storeBuffers(): SharedArrayBuffer[] {
	return shared === undefined
		? []
		: [shared.store, shared.tmp];
}

// They're made again once an append to the store didn't fit, or a run leaves less than half of /tmp or ran out of it
// (ENOSPC), unless another run has made them again already: what the store kept is read from disk again as runs need
// it, which beats a run that can't install one.
export function renewIfFull(used: Stores, { room = 1, error }: { "room"?: number; "error"?: string } = {}): boolean {
	const full = (room < LEAST_ROOM || error?.includes("ENOSPC") === true || new Store(used.store).full) && shared === used;

	if (full) {
		shared = undefined;
	}

	return full;
}

// The page's own, made again as the run host's were (D-51), so its /tmp is as empty as theirs.
export function renew(): void {
	shared = undefined;
	sharedStores();
}

// A worker's ask for a package's tree, what of it earlier runs required unpacked onto disk at once, and the worker woken
// as it's done, one that failed too: it asks for what isn't there itself, as a require reaches it.
export function fetchFor({ fetch, done }: Fetching): void {
	void ask({ "prefetch": fetch }).finally(function() {
		const word = new Int32Array(done);

		Atomics.store(word, 0, 1);
		Atomics.notify(word, 0);
	});
}
