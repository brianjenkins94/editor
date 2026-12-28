/// <reference types="vite/client" />
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type { Said } from "almostnode/runtime";
import type { Answered, Gate } from "./gate";
import type { ThreadHeard, ThreadSays } from "./thread-says";
import { createHub, requestOnce } from "@brianjenkins94/hub";
import { configure, defaultContext, fs, InMemory } from "@zenfs/core";
import { sharedMount } from "../shared/shared-mount";
import { watchWorkspaceStore } from "../shared/workspace-changes";
import { decidedWorld, decideShared } from "./decided";
import { Request, Response } from "./fetch";
import { anySite } from "./sites";
import { Effects, reply } from "./thread-says";
import { createUnderway } from "./underway";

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
	// (what its calls are decided by, as its run's are: F-58, D-17)
	"policy": Policy;
	"live": boolean;
	// (where the program that started it is, and hears it)
	"program": MessagePort;
	// (where it's heard, and hears, whatever that program is doing)
	"port": MessagePort;
}

// (what it counts is its run's, as the run's own worker's is: no one asks for it)
(globalThis as { "__evidence"?: { "quiet": () => void } }).__evidence?.quiet();

// What a thread prints, which goes out as the run's own, as a Node thread's stdout is its process's.
export interface Written { "write": string; "stream": "out" | "err" }

// (what a thread imports that reaches the world: it starts no command, as nothing here starts one for it, F-195)
const DECIDED = new Set(["fs", "fs/promises", "http", "https", "module", "wasi"]);

// (the most an answer to what it asks can hold: a value it's given, and the policy from then on)
const ANSWER_BYTES = 64 * 1024 * 1024;

// A program's worker_threads Worker: the file runs in almostnode, in this Web Worker, over the same files as the run that
// started it, as rolldown's wasm32-wasi binding runs its threads (D-27).
addEventListener("message", async function(event: MessageEvent) {
	const { code, filename = "/worker-eval.cjs", workerData, threadId, cwd, env, buffer, store, disk, tmp, synced, policy, live, program, port: page } = event.data as Begun;
	const say = (said: Said | Written, transfer: Transferable[] = []): void => {
		program.postMessage(said, transfer);
	};
	const tell = (said: ThreadSays): void => {
		page.postMessage(said);
	};
	const linked = createHub({ "id": "thread" });
	const { ready } = linked.link({
		"send": function(message) {
			tell({ "hub": message });
		},
		"listen": function(hears) {
			page.onmessage = function({ data }: MessageEvent<ThreadHeard>) {
				hears(data.hub);
			};

			return function() {
				page.onmessage = null;
			};
		}
	});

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
			tell({ "wrote": changes });
		});
	}

	const [almostnode, { baselineOf, compiledIn, installer }, { Store }, { Disk }] = await Promise.all([
		import("almostnode/runtime"),
		import("../npm/install"),
		import("../npm/store"),
		import("../npm/disk")
	]);
	const { becomeThread, MessagePort, Runtime, StartsSmall, timersSet } = almostnode;

	WebAssembly.Memory = StartsSmall;

	const effects = new Effects(function(changed) {
		tell({ "effects": changed });
	});
	const port = new MessagePort(function(value, transfer) {
		// (what started it may end it once it hears this)
		effects.tell();
		say({ "message": value }, transfer);
	});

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

	const shared = new Store(store);
	const packages = new Runtime({
		"cwd": cwd,
		"env": env,
		// (a package the thread needs is installed as the run installs one, its link in the thread's own memory)
		"install": installer("/workspace", shared, new Disk(disk), new Int32Array(synced)),
		"compiled": compiledIn(shared, new Disk(disk)),
		"required": (id, from, loaded) => world.ofPackage.module(id, from, loaded) ?? (from.includes("/node_modules/") || !DECIDED.has(id)
			? undefined
			: world.program.module(id, loaded)),
		"globalsFor": (from) => world.ofPackage.globals(from) ?? world.program,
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
	// A call the policy asks about is put to the person by the page, and the thread waits there for the answer: the program
	// that started it may be waiting on it (D-73).
	const gate: Gate = {
		"policy": policy,
		"live": live,
		"tmp": "/tmp",
		"effects": effects,
		"bytes": (text) => (packages.requireFrom(cwd + "/[globals]")("buffer") as typeof import("node:buffer")).Buffer.from(text),
		"ask": function(asked) {
			effects.tell();

			const { "policy": since, ...answered } = reply(ANSWER_BYTES, function(buffer) {
				tell({ "asks": asked, "reply": buffer });
			}) as Answered & { "policy"?: Policy };

			gate.policy = since ?? gate.policy;

			return answered;
		}
	};
	const reach = anySite(linked, globalThis.fetch.bind(globalThis));
	const world = decidedWorld({
		"gate": gate,
		"hub": linked,
		"tabbed": ready.then(async () => requestOnce(linked, "virtual.tab", undefined, { "timeoutMs": Infinity }) as Promise<string>).catch(() => undefined),
		"underway": underway,
		// (what it can send another way is known once it's linked)
		"fetch": async function(input, init) {
			await ready;

			return reach(input, init);
		},
		"WebSocket": globalThis.WebSocket,
		"almostnode": almostnode,
		"baseline": baselineOf("/workspace"),
		"directory": () => process.cwd()
	});
	let exited = false;

	Object.assign(globalThis, { "Request": Request, "Response": Response });
	decideShared(world, process);
	process.once("exit", function(code) {
		exited = true;
		effects.tell();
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

	// (what it was sent before its file had run waited on the port)
	program.onmessage = function(message: MessageEvent) {
		try {
			port.hear(message.data);
		} catch (error) {
			say({ "write": String((error as Error)?.stack ?? error) + "\n", "stream": "err" });
		}
	};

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
