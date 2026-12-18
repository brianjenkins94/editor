import { EventEmitter } from "node:events";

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
	private readonly thread: Thread | undefined;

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
		this.thread.listen((said) => {
			if ("message" in said) {
				this.emit("message", said.message);
			} else if ("online" in said) {
				this.emit("online");
			} else if ("error" in said) {
				this.emit("error", said.error);
			} else {
				this.emit("exit", said.exit);
			}
		});
	}

	public postMessage(value: unknown, transferList?: Transferable[]): void {
		if (this.thread === undefined) {
			throw Object.assign(new Error("Unable to start a thread: nothing can be started here."), { "code": "ENOSYS" });
		}

		this.thread.postMessage(value, transferList);
	}

	public terminate(): Promise<number> {
		this.thread?.terminate();
		this.emit("exit", 1);

		return Promise.resolve(1);
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods */
	public ref(): void {
		// (a thread doesn't keep the run going: the program waits on what it asked of it)
	}

	public unref(): void {
		// (a thread doesn't keep the run going: the program waits on what it asked of it)
	}

	public getHeapSnapshot(): Promise<unknown> {
		return Promise.resolve({});
	}
	/* eslint-enable ts/class-methods-use-this */
}

// A port: a thread's parentPort posts what its host gives it to post, and hears what the host emits on it.
export class MessagePort extends EventEmitter {
	private readonly post: ((value: unknown, transfer?: Transferable[]) => void) | undefined;
	// (what came before anything listened, held as Node's port holds it until a listener starts it: D-27)
	private held: unknown[] | undefined = [];

	public constructor(post?: (value: unknown, transfer?: Transferable[]) => void) {
		super();
		this.post = post;
		this.on("newListener", (name) => {
			if (name === "message") {
				this.start();
			}
		});
	}

	public override emit(name: string | symbol, ...values: unknown[]): boolean {
		if (name === "message" && this.held !== undefined) {
			this.held.push(values[0]);

			return false;
		}

		return super.emit(name, ...values);
	}

	public postMessage(value: unknown, transferList?: Transferable[]): void {
		this.post?.(value, transferList);
	}

	public start(): void {
		const { held } = this;

		if (held === undefined) {
			return;
		}

		this.held = undefined;
		queueMicrotask(() => {
			for (const value of held) {
				super.emit("message", value);
			}
		});
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods */

	public close(): void {
		// (a port in the editor has no other end, so there's nothing to close)
	}

	public ref(): void {
		// (a port in the editor has no other end, so nothing keeps the event loop alive)
	}

	public unref(): void {
		// (a port in the editor has no other end, so nothing keeps the event loop alive)
	}
	/* eslint-enable ts/class-methods-use-this */
}

export class MessageChannel {
	public port1 = new MessagePort();
	public port2 = new MessagePort();
}

export class BroadcastChannel extends EventEmitter {
	public name: string;

	public constructor(name: string) {
		super();
		this.name = name;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and the editor runs on one thread, so there's no one to broadcast to */
	public postMessage(message: unknown): void {
    // No-op in single-threaded environment
	}

	public close(): void {
		// (the editor runs on one thread, so there's no channel to close)
	}
	/* eslint-enable ts/class-methods-use-this */

	public ref(): this {
		return this;
	}

	public unref(): this {
		return this;
	}
}

export function moveMessagePortToContext(
	port: MessagePort,
	contextifiedSandbox: unknown
): MessagePort {
	return port;
}

export function receiveMessageOnPort(port: MessagePort): { "message": unknown } | undefined {
	return undefined;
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
	"BroadcastChannel": BroadcastChannel,
	"moveMessagePortToContext": moveMessagePortToContext,
	"receiveMessageOnPort": receiveMessageOnPort,
	"SHARE_ENV": SHARE_ENV,
	"markAsUntransferable": markAsUntransferable,
	"getEnvironmentData": getEnvironmentData,
	"setEnvironmentData": setEnvironmentData
};
