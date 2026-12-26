import type { Spawned } from "almostnode/runtime";
import type { WorkspaceChange } from "../../shared/workspace-changes";
import type { Answered } from "../../capabilities/gate";
import type { Begun } from "../thread";
import type { ThreadSays } from "../thread-says";
import type { Channeled, ChildHeard, Ended, Fetching, Resized, Said, Skipping, Spawning, Started, Threading, ThreadStarted, ThreadTold, Typed } from "../worker";
import type { Leveling } from "./level";
import { watchWorker } from "@brianjenkins94/editor-api/failures";
import { CONTROL_BYTES, setBreaks } from "../paused";
import { fetchFor, renewIfFull, sharedStores } from "../../npm/stores";

// What a run starts with that a message carries: the rest is the host's own memory.
export type Starting = Omit<Started, "buffer" | "store" | "disk" | "tmp" | "synced" | "control" | "port"> & { "control": Int32Array };

// What the page says to the host: of a run, by its number, or of the copies (D-51).
export type ToHost = { "run": number } & ({ "start": Starting } | { "control": Int32Array } | { "breakpoints": Started["breakpoints"] } | { "synced": true } | { "hub": unknown } | { "reply": number; "came": Spawned | Answered } | { "stop": true } | Resized | Typed | Skipping | ChildHeard | Channeled | ThreadTold) | { "level": Leveling };

// What the host says to the page. A run it started for a program is asked for by a number, which its answer has.
export type ToPage = { "run": number } & ({ "said": Exclude<Said, Spawning | Fetching | { "wrote": unknown } | ThreadStarted> | Omit<ThreadStarted, "begins"> | Threading | (Pick<Spawning, "spawn"> & { "reply": number }) } | { "failed": string }) | { "level": Leveling } | { "renewed": true } | { "up": true };

// What a program wrote, gathered, and told to the page before anything that could show it was written.
export interface Writes { "changed": (changes: WorkspaceChange[]) => void; "tell": () => void; "waits": () => boolean }

interface Going { "port": MessagePort; "worker": Worker; "control": Int32Array; "synced": Int32Array; "replies": Map<number, SharedArrayBuffer>; "threads": Map<number, { "worker": Worker; "port": MessagePort }>; "stores": ReturnType<typeof sharedStores> }

export function unspawned(error: string): Spawned {
	return {
		"status": null,
		"stdout": "",
		"stderr": "",
		"error": error
	};
}

// (the answer, where the worker that's waiting on it reads it)
function answer(buffer: SharedArrayBuffer, said: Spawned | Answered): void {
	let bytes = new TextEncoder().encode(JSON.stringify(said));

	if (8 + bytes.length > buffer.maxByteLength) {
		bytes = new TextEncoder().encode(JSON.stringify(unspawned("What node printed is more than a run can be answered with.")));
	}

	const words = new Int32Array(buffer, 0, 2);

	buffer.grow(8 + bytes.length);
	new Uint8Array(buffer, 8).set(bytes);
	words[1] = bytes.length;
	Atomics.store(words, 0, 1);
	Atomics.notify(words, 0);
}

// (the word last: the worker reads the rest as it wakes)
function set(words: Int32Array, to: Int32Array): void {
	words.set(to.subarray(1), 1);
	Atomics.store(words, 0, to[0]);
	Atomics.notify(words, 0);
}

// How long what's written waits to be told when nothing else is said, and never less than it last took, times this, so a
// file that grows a piece at a time isn't told whole at each.
const TELL_MS = 10;
const TELL_SHARE = 4;

// The run host's side: each run a worker, on `buffer`, the workspace as this realm has it, and the stores its runs
// share. `renewed` hears that /tmp was made again.
export function serveRuns(buffer: SharedArrayBuffer, writes: Writes, say: (message: ToPage, transfer?: Transferable[]) => void, renewed: () => void): (message: Exclude<ToHost, { "level": unknown }>) => void {
	const runs = new Map<number, Going>();
	let telling: ReturnType<typeof setTimeout> | undefined;
	let took = 0;

	function tell(): void {
		clearTimeout(telling);
		telling = undefined;

		const began = performance.now();

		writes.tell();
		took = performance.now() - began;

		if (writes.waits()) {
			later();
		}
	}

	function later(): void {
		telling ??= setTimeout(tell, Math.max(TELL_MS, took * TELL_SHARE));
	}

	function wrote(changes: WorkspaceChange[]): void {
		writes.changed(changes);
		later();
	}

	// (where what's waited on is answered, by a number)
	function awaited(going: Going, buffer: SharedArrayBuffer): number {
		const reply = going.replies.size;

		going.replies.set(reply, buffer);

		return reply;
	}

	function heardThread(run: number, going: Going, thread: number, said: ThreadSays): void {
		if ("wrote" in said) {
			wrote(said.wrote);

			return;
		}

		if ("asks" in said) {
			tell();
		}

		say({
			"run": run,
			"said": {
				"thread": thread,
				"threadSaid": "asks" in said
					? { "asks": said.asks, "reply": awaited(going, said.reply) }
					: said
			}
		});
	}

	// A thread of a run's is started here, as this realm never waits: the program may already be waiting on it (D-73).
	function startThread(run: number, going: Going, { thread, begins, calls }: ThreadStarted): void {
		const worker = new Worker(new URL("../thread.ts", import.meta.url), { "type": "module" });
		const { port1, port2 } = new MessageChannel();

		going.threads.set(thread, { "worker": worker, "port": port1 });
		say({ "run": run, "said": { "thread": thread, "calls": calls } });
		port1.onmessage = function(event: MessageEvent) {
			heardThread(run, going, thread, event.data as ThreadSays);
		};
		watchWorker(worker, "run-thread", function(message) {
			going.port.postMessage({ "threadFailed": thread, "message": message });
		});
		worker.postMessage({ ...begins, "port": port2 } satisfies Begun, [begins.program, port2]);
	}

	function heard(run: number, going: Going, said: Said): void {
		if ("wrote" in said) {
			wrote(said.wrote);
		} else if ("thread" in said) {
			startThread(run, going, said);
		} else if ("fetch" in said) {
			fetchFor(said);
		} else if ("spawn" in said) {
			const reply = awaited(going, said.reply);

			tell();
			say({
				"run": run,
				"said": { "spawn": said.spawn, "reply": reply }
			});
		} else {
			// (what it prints and the values it makes are many, and show nothing it wrote)
			if (!("log" in said || "write" in said || "values" in said)) {
				tell();
			}

			if ("ran" in said) {
				renew(going, said);
			} else if ("threadEnded" in said) {
				going.threads.get(said.threadEnded).worker.terminate();
			}

			say({ "run": run, "said": said });
		}
	}

	function renew(going: Going, ended: Ended): void {
		if (renewIfFull(going.stores, ended)) {
			sharedStores();
			renewed();
		}
	}

	function start(run: number, started: Starting): void {
		const worker = new Worker(new URL("../worker.ts", import.meta.url), { "type": "module" });
		// (a port, not the worker itself: what's on it still comes once the worker is ended, so what a stopped program wrote
		// is told)
		const { port1, port2 } = new MessageChannel();
		const going: Going = {
			"port": port1,
			"worker": worker,
			"control": new Int32Array(new SharedArrayBuffer(CONTROL_BYTES)),
			"synced": new Int32Array(new SharedArrayBuffer(4)),
			"replies": new Map(),
			"threads": new Map(),
			"stores": sharedStores()
		};

		runs.set(run, going);
		set(going.control, started.control);
		port1.onmessage = function(event: MessageEvent) {
			heard(run, going, event.data as Said);
		};

		// (a module that couldn't load says so, where its error event's message is empty)
		watchWorker(worker, "run-worker", function(message) {
			say({ "run": run, "failed": message });
		});
		worker.postMessage({
			...started,
			"buffer": buffer,
			"control": going.control.buffer as SharedArrayBuffer,
			"synced": going.synced.buffer as SharedArrayBuffer,
			"port": port2,
			...going.stores
		} satisfies Started, [port2]);
	}

	return function(message) {
		const { run } = message;

		if ("start" in message) {
			start(run, message.start);

			return;
		}

		const going = runs.get(run);

		if (going === undefined) {
			return;
		}

		if ("control" in message) {
			set(going.control, message.control);
		} else if ("breakpoints" in message) {
			setBreaks(going.control, message.breakpoints);
		} else if ("synced" in message) {
			Atomics.store(going.synced, 0, 1);
			Atomics.notify(going.synced, 0);
		} else if ("reply" in message) {
			answer(going.replies.get(message.reply), message.came);
		} else if ("tells" in message) {
			going.threads.get(message.thread)?.port.postMessage(message.tells);
		} else if ("stop" in message) {
			going.worker.terminate();

			for (const { worker } of going.threads.values()) {
				worker.terminate();
			}

			runs.delete(run);
		} else {
			going.port.postMessage(message);
		}
	};
}
