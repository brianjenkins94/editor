import { EventEmitter } from "node:events";
import { isEntry } from "@brianjenkins94/util/env";
import { keep, letGo } from "./alive";

// What a thread says to the Worker that started it.
export type Said = { "message": unknown } | { "online": true } | { "error": unknown } | { "exit": number };

// A thread, as its host started it: what it's sent, what it says, and its end.
export interface Thread {
	"postMessage": (value: unknown, transfer?: Transferable[]) => void;
	"listen": (heard: (said: Said) => void) => void;
	"terminate": () => void;
}

// (with `eval`, what it's given is its code, not its file)
export interface ThreadOptions { "workerData"?: unknown; "threadId": number; "eval": boolean }

// What starts a thread, the host's (setThreads): Run File's runs the file in a Web Worker of its own, over the run's
// files, as rolldown's wasm32-wasi binding runs its threads. Without one, nothing can be started.
let threads: ((filename: string, options: ThreadOptions) => Thread) | undefined;
let started = 0;

export function setThreads(given: typeof threads): void {
	threads = given;
}

// (a thread's own, which its host's entry sets before it runs the file, read through the module's getters)
const self: { "isMainThread": boolean; "parentPort": MessagePort | null; "workerData": unknown; "threadId": number } = {
	"isMainThread": true,
	"parentPort": null,
	"workerData": null,
	"threadId": 0
};

export function becomeThread(port: MessagePort, data: unknown, id: number): void {
	self.isMainThread = false;
	self.parentPort = port;
	self.workerData = data;
	self.threadId = id;
}

export class Worker extends EventEmitter {
	public threadId: number;
	public resourceLimits = {};
	private thread: Thread | undefined;

	public constructor(filename: string | URL, options: { "workerData"?: unknown; "eval"?: boolean } = {}) {
		super();
		started += 1;
		this.threadId = started;

		// Without a host, the thread never starts, and what's sent to it says so: a module that makes one as it loads and
		// may never use it loads, as eslint-plugin-jsonc's synckit worker for one rule does.
		if (threads === undefined) {
			return;
		}

		this.thread = threads(filename instanceof URL
			? decodeURIComponent(filename.pathname)
			: filename, { "workerData": options.workerData, "threadId": this.threadId, "eval": options.eval === true });
		keep(this);
		this.thread.listen((said) => {
			if ("message" in said) {
				this.emit("message", said.message);
			} else if ("online" in said) {
				this.emit("online");
			} else if ("error" in said) {
				// (what it leaves uncaught ends it, as Node's)
				try {
					this.emit("error", said.error);
				} finally {
					this.ended(1);
				}
			} else {
				this.ended(said.exit);
			}
		});
	}

	public postMessage(value: unknown, transferList?: Transferable[]): void {
		if (threads === undefined) {
			throw Object.assign(new Error("Unable to start a thread: nothing can be started here."), { "code": "ENOSYS" });
		}

		this.thread?.postMessage(value, transferList);
	}

	public async terminate(): Promise<number | undefined> {
		const { thread } = this;

		if (thread === undefined) {
			return undefined;
		}

		await Promise.resolve();
		this.ended(1);

		return 1;
	}

	// (it keeps the run going until it ends, as Node's does)
	public ref(): void {
		if (this.thread !== undefined) {
			keep(this);
		}
	}

	public unref(): void {
		letGo(this);
	}

	private ended(code: number): void {
		if (this.thread !== undefined) {
			this.thread.terminate();
			this.thread = undefined;
			this.threadId = -1;
			letGo(this);
			this.emit("exit", code);
		}
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods */
	public getHeapSnapshot(): Promise<unknown> {
		return Promise.resolve({});
	}
	/* eslint-enable ts/class-methods-use-this */
}

// A port, which posts where it's made to: a thread's parentPort to its host, and one of a channel's to the other. What
// comes waits until something listens, as Node's port holds it until a listener starts it (D-27), and one that's listened
// to, or ref'd, keeps the process going until it's closed or unref'd.
export class MessagePort extends EventEmitter {
	private readonly post: ((value: unknown, transfer?: Transferable[]) => void) | undefined;
	private readonly came: unknown[] = [];
	private started = false;
	private closed = false;
	// (closed with the other end of its channel)
	private other: MessagePort | undefined;

	public constructor(post?: (value: unknown, transfer?: Transferable[]) => void) {
		super();
		this.post = post;
		this.on("newListener", (name) => {
			if (name === "message") {
				this.start();
				this.ref();
			}
		});
		this.on("removeListener", (name) => {
			if (name === "message" && this.listenerCount("message") === 0) {
				this.unref();
			}
		});
	}

	public static pair(): [MessagePort, MessagePort] {
		const ports: [MessagePort, MessagePort] = [
			new MessagePort((value, transfer) => {
				ports[1].hear(structuredClone(value, { "transfer": transfer }));
			}),
			new MessagePort((value, transfer) => {
				ports[0].hear(structuredClone(value, { "transfer": transfer }));
			})
		];

		[ports[0].other, ports[1].other] = [ports[1], ports[0]];

		return ports;
	}

	// (what's come and hasn't been heard, the first of it, as receiveMessageOnPort takes it without waiting)
	public static taken(port: MessagePort): { "message": unknown } | undefined {
		return port.came.length === 0
			? undefined
			: { "message": port.came.shift() };
	}

	public hear(value: unknown): void {
		if (!this.closed) {
			this.came.push(value);
			this.deliver();
		}
	}

	public postMessage(value: unknown, transferList?: Transferable[]): void {
		if (!this.closed) {
			this.post?.(value, transferList);
		}
	}

	public start(): void {
		this.started = true;
		this.deliver();
	}

	public close(): void {
		for (const port of [this, this.other]) {
			if (port !== undefined && !port.closed) {
				// (once what was sent before it has come, as Node's)
				setTimeout(() => {
					port.closed = true;
					letGo(port);
					port.emit("close");
				}, 0);
			}
		}
	}

	public ref(): void {
		if (!this.closed) {
			keep(this);
		}
	}

	public unref(): void {
		letGo(this);
	}

	private deliver(): void {
		if (this.started && this.came.length > 0) {
			queueMicrotask(() => {
				if (this.came.length > 0) {
					this.emit("message", this.came.shift());
					this.deliver();
				}
			});
		}
	}
}

export class MessageChannel {
	public port1: MessagePort;
	public port2: MessagePort;

	public constructor() {
		[this.port1, this.port2] = MessagePort.pair();
	}
}

export function moveMessagePortToContext(
	port: MessagePort,
	contextifiedSandbox: unknown
): MessagePort {
	return port;
}

export function receiveMessageOnPort(port: MessagePort): { "message": unknown } | undefined {
	return MessagePort.taken(port);
}

export const SHARE_ENV = Symbol.for("nodejs.worker_threads.SHARE_ENV");

export function markAsUntransferable(object: unknown): void {
  // No-op
}

export function getEnvironmentData(key: unknown): unknown {
	return undefined;
}

export function setEnvironmentData(key: unknown, value: unknown): void {
  // No-op
}

export default {
	// (a thread's own, as its entry sets them)
	get "isMainThread"() {
		return self.isMainThread;
	},
	get "parentPort"() {
		return self.parentPort;
	},
	get "workerData"() {
		return self.workerData;
	},
	get "threadId"() {
		return self.threadId;
	},
	"Worker": Worker,
	"MessageChannel": MessageChannel,
	"MessagePort": MessagePort,
	// (the run's own, which its threads share)
	get "BroadcastChannel"() {
		return globalThis.BroadcastChannel;
	},
	"moveMessagePortToContext": moveMessagePortToContext,
	"receiveMessageOnPort": receiveMessageOnPort,
	"SHARE_ENV": SHARE_ENV,
	"markAsUntransferable": markAsUntransferable,
	"getEnvironmentData": getEnvironmentData,
	"setEnvironmentData": setEnvironmentData
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const real = await import("node:worker_threads");
	const turn = async () => new Promise((resolve) => {
		setTimeout(resolve, 20);
	});

	// A channel's ports hear each other as Node's do: a copy, held until it's listened for, taken without waiting, and
	// nothing once either is closed.
	async function said({ "MessageChannel": Channel, "receiveMessageOnPort": receive }: { "MessageChannel": typeof real.MessageChannel; "receiveMessageOnPort": typeof real.receiveMessageOnPort }): Promise<unknown[]> {
		const { port1, port2 } = new Channel();
		const seen: unknown[] = [];
		const sent = { "n": 1 };

		port1.postMessage(sent);
		sent.n = 2;
		port1.postMessage("two");
		seen.push(receive(port2), receive(port2), receive(port2));
		port1.postMessage("held");
		await turn();
		port2.on("message", (message) => {
			seen.push(message);
			port2.postMessage(["back", message]);
		});
		port1.on("message", (message) => {
			seen.push(message);
		});
		port2.on("close", () => {
			seen.push("closed");
		});
		await turn();
		port1.postMessage("last");
		await turn();
		port1.close();
		await turn();
		port2.postMessage("unheard");
		await turn();

		return seen;
	}

	assert.deepEqual(await said({ "MessageChannel": MessageChannel, "receiveMessageOnPort": receiveMessageOnPort } as never), await said(real));

	// A Worker keeps its process going until its thread ends, which it hears once.
	const { keeps } = await import("./alive");
	const { port1 } = new MessageChannel();
	const deaf = (): undefined => undefined;

	// (as does a port that's ref'd, until its last listener goes)
	port1.ref();
	assert.equal(keeps(port1), true);
	port1.on("message", deaf);
	port1.off("message", deaf);
	assert.equal(keeps(port1), false);

	let tell: (told: Said) => void;
	const ended: number[] = [];

	setThreads(() => ({
		"postMessage": () => undefined,
		"listen": (heard) => {
			tell = heard;
		},
		"terminate": () => undefined
	}));

	const worker = new Worker("/thread.mjs");

	worker.on("exit", (code) => {
		ended.push(code as number);
	});
	assert.equal(keeps(worker), true);
	tell({ "exit": 3 });
	assert.equal(keeps(worker), false);
	assert.equal(await worker.terminate(), undefined);
	assert.deepEqual([ended, worker.threadId], [[3], -1]);
	setThreads(undefined);
}
