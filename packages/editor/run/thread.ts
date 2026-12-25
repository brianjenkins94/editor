/// <reference types="vite/client" />
import type { Said } from "almostnode/runtime";
import { configure, defaultContext, fs, InMemory } from "@zenfs/core";
import { createUnderway } from "./underway";
import { sharedMount } from "../shared/shared-mount";
import { watchWorkspaceStore } from "../shared/workspace-changes";

// What a thread starts with: the file its Worker was given, or its code, the run's files, and the process it's part of.
export interface Begun {
	"filename"?: string;
	"code"?: string;
	"workerData": unknown;
	"threadId": number;
	"cwd": string;
	"env": Record<string, string>;
	"buffer": SharedArrayBuffer;
	"store": SharedArrayBuffer;
	"disk": SharedArrayBuffer;
	"tmp": SharedArrayBuffer;
	"synced": SharedArrayBuffer;
	// (where what it writes is told, as it's written: a thread may never be idle to tell it later)
	"writes": MessagePort;
}

// (what it counts is its run's, as the run's own worker's is: no one asks for it)
(globalThis as { "__evidence"?: { "quiet": () => void } }).__evidence?.quiet();

// (this Web Worker's own, kept: a thread's file may set globalThis.postMessage, as Node has none)
const post = globalThis.postMessage.bind(globalThis);

// What a thread prints, which goes out as the run's own, as a Node thread's stdout is its process's.
export interface Written { "write": string; "stream": "out" | "err" }

function say(said: Said | Written, transfer: Transferable[] = []): void {
	post(said, { "transfer": transfer });
}

// A program's worker_threads Worker: the file runs in almostnode, in this Web Worker, over the same files as the run that
// started it, as rolldown's wasm32-wasi binding runs its threads (D-27). What it's sent before it's begun waits.
const waiting: MessageEvent[] = [];
let begun = false;
let heard: ((event: MessageEvent) => void) | undefined;

addEventListener("message", async function(event: MessageEvent) {
	if (heard !== undefined) {
		heard(event);

		return;
	}

	if (begun) {
		waiting.push(event);

		return;
	}

	begun = true;

	const { code, filename = "/worker-eval.cjs", workerData, threadId, cwd, env, buffer, store, disk, tmp, synced, writes } = event.data as Begun;

	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": sharedMount(buffer),
			"/tmp": sharedMount(tmp)
		}
	});

	// (code it was given is a file in this thread's own memory, which no one else sees)
	if (code !== undefined) {
		fs.writeFileSync(filename, code);
	}

	for (const folder of ["/workspace", "/tmp"]) {
		watchWorkspaceStore(defaultContext.mounts.get(folder), folder, () => undefined, undefined, function(changes) {
			writes.postMessage(changes);
		});
	}

	const [{ becomeThread, MessagePort, Runtime, timersSet }, { installer }, { Store }, { Disk }] = await Promise.all([
		import("almostnode/runtime"),
		import("../npm/install"),
		import("../npm/store"),
		import("../npm/disk")
	]);
	const port = new MessagePort(function(value, transfer) {
		say({ "message": value }, transfer);
	});

	heard = function(message) {
		try {
			port.hear(message.data);
		} catch (error) {
			say({ "write": String((error as Error)?.stack ?? error) + "\n", "stream": "err" });
		}
	};

	becomeThread(port, workerData, threadId);

	// What a Web Worker has and Node's globalThis hasn't, as plain properties a file sets as it would in Node: rolldown's
	// thread sets self, and an onmessage it calls itself, which a Web Worker's would also hear.
	for (const [name, value] of Object.entries({ "self": globalThis, "onmessage": null, "postMessage": undefined })) {
		Object.defineProperty(globalThis, name, {
			"value": value,
			"writable": true,
			"configurable": true,
			"enumerable": true
		});
	}

	const packages = new Runtime({
		"cwd": cwd,
		"env": env,
		// (a package the thread needs is installed as the run installs one, its link in the thread's own memory)
		"install": installer("/workspace", new Store(store), new Disk(disk), new Int32Array(synced)),
		"onConsole": function(method, values) {
			const { format } = packages.requireFrom(cwd + "/[console]")("util") as typeof import("node:util");

			say({
				"write": format(...values) + "\n",
				"stream": method === "error" || method === "warn"
					? "err"
					: "out"
			});
		},
		"onStdout": function(data) {
			say({ "write": data, "stream": "out" });
		},
		"onStderr": function(data) {
			say({ "write": data, "stream": "err" });
		}
	});

	const underway = createUnderway();
	const process = packages.getProcess();
	let exited = false;

	globalThis.fetch = underway.fetch(globalThis.fetch);
	process.once("exit", function(code) {
		exited = true;
		say({ "exit": Number(code) });
		close();
	});
	say({ "online": true });

	try {
		packages.requireFrom(filename, {})(filename);
	} catch (error) {
		if (!exited) {
			say({ "error": error });
		}

		return;
	}

	for (const message of waiting.splice(0)) {
		heard(message);
	}

	// (until nothing's left to hear, to fire or to be answered, as the run's own is waited for: run/worker.ts)
	do {
		await timersSet();
		await underway.ended();
		await new Promise(function(resolve) {
			setTimeout(resolve, 0);
		});
	} while (timersSet() !== undefined || underway.ended() !== undefined);

	if (!exited) {
		process.emit("exit", process.exitCode ?? 0);
	}
});
