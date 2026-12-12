/**
 * Node.js process shim
 * Provides minimal process object for browser environment
 * Process is an EventEmitter in Node.js
 */

import { EventEmitter } from "node:events";

// eslint-disable-next-line ts/no-explicit-any -- a listener takes whatever its event passes, so its parameters can be any type
export type EventListener = (...args: any[]) => void;

export type ProcessEnv = Record<string, string | undefined>;

// Stream-like interface with EventEmitter methods
interface ProcessStream {
	"isTTY": boolean;
	"on": (event: string, listener: EventListener) => ProcessStream;
	"once": (event: string, listener: EventListener) => ProcessStream;
	"off": (event: string, listener: EventListener) => ProcessStream;
	"emit": (event: string, ...args: unknown[]) => boolean;
	"addListener": (event: string, listener: EventListener) => ProcessStream;
	"removeListener": (event: string, listener: EventListener) => ProcessStream;
	"removeAllListeners": (event?: string) => ProcessStream;
	"setMaxListeners": (n: number) => ProcessStream;
	"getMaxListeners": () => number;
	"listenerCount": (event: string) => number;
	"listeners": (event: string) => EventListener[];
	"rawListeners": (event: string) => EventListener[];
	"prependListener": (event: string, listener: EventListener) => ProcessStream;
	"prependOnceListener": (event: string, listener: EventListener) => ProcessStream;
	"eventNames": () => (string | symbol)[];
	"pause"?: () => ProcessStream;
	"resume"?: () => ProcessStream;
	"setEncoding"?: (encoding: string) => ProcessStream;
}

interface ProcessWritableStream extends ProcessStream {
	"write": (data: string | Buffer, encoding?: string, callback?: () => void) => boolean;
	"end"?: (data?: string, callback?: () => void) => void;
}

interface ProcessReadableStream extends ProcessStream {
	"read"?: (size?: number) => string | Buffer | null;
	"setRawMode"?: (mode: boolean) => ProcessReadableStream;
}

export interface Process {
	"env": ProcessEnv;
	"exitCode"?: number | string;
	"cwd": () => string;
	"chdir": (directory: string) => void;
	"platform": string;
	"version": string;
	"versions": { "node": string; "v8": string; "uv": string };
	"features": { "typescript": string };
	"argv": string[];
	"getBuiltinModule"?: (id: string) => unknown;
	"argv0": string;
	"execPath": string;
	"execArgv": string[];
	"pid": number;
	"ppid": number;
	"exit": (code?: number) => never;
	"nextTick": (callback: (...args: unknown[]) => void, ...args: unknown[]) => void;
	"stdout": ProcessWritableStream;
	"stderr": ProcessWritableStream;
	"stdin": ProcessReadableStream;
	"hrtime": {
		(time?: [number, number]): [number, number];
		"bigint": () => bigint;
	};
	"memoryUsage": () => { "rss": number; "heapTotal": number; "heapUsed": number; "external": number; "arrayBuffers": number };
	"uptime": () => number;
	"cpuUsage": () => { "user": number; "system": number };
  // EventEmitter methods
	"on": (event: string, listener: EventListener) => Process;
	"once": (event: string, listener: EventListener) => Process;
	"off": (event: string, listener: EventListener) => Process;
	"emit": (event: string, ...args: unknown[]) => boolean;
	"addListener": (event: string, listener: EventListener) => Process;
	"removeListener": (event: string, listener: EventListener) => Process;
	"removeAllListeners": (event?: string) => Process;
	"listeners": (event: string) => EventListener[];
	"listenerCount": (event: string) => number;
	"prependListener": (event: string, listener: EventListener) => Process;
	"prependOnceListener": (event: string, listener: EventListener) => Process;
	"eventNames": () => (string | symbol)[];
	"setMaxListeners": (n: number) => Process;
	"getMaxListeners": () => number;
  // IPC support (used by child_process.fork)
	"send"?: (message: unknown, callback?: (error: Error | null) => void) => boolean;
	"connected"?: boolean;
  // Internal debug counter
	// eslint-disable-next-line ts/naming-convention -- a property on the process object packages see, underscored as internal
	"_cwdCallCount"?: number;
}

// Helper to create a stream-like object with EventEmitter methods
function createProcessStream(
	isWritable: boolean,
	writeImpl?: (data: string) => boolean
): ProcessWritableStream | ProcessReadableStream {
	const emitter = new EventEmitter();

	const stream: ProcessWritableStream & ProcessReadableStream = {
		"isTTY": false,

		"on": function(event: string, listener: EventListener) {
			emitter.on(event, listener);

			return stream;
		},
		"once": function(event: string, listener: EventListener) {
			emitter.once(event, listener);

			return stream;
		},
		"off": function(event: string, listener: EventListener) {
			emitter.off(event, listener);

			return stream;
		},
		"emit": function(event: string, ...args: unknown[]) {
			return emitter.emit(event, ...args);
		},
		"addListener": function(event: string, listener: EventListener) {
			emitter.addListener(event, listener);

			return stream;
		},
		"removeListener": function(event: string, listener: EventListener) {
			emitter.removeListener(event, listener);

			return stream;
		},
		"removeAllListeners": function(event?: string) {
			emitter.removeAllListeners(event);

			return stream;
		},
		"setMaxListeners": function(count: number) {
			emitter.setMaxListeners(count);

			return stream;
		},
		"getMaxListeners": function() {
			return emitter.getMaxListeners();
		},
		"listenerCount": function(event: string) {
			return emitter.listenerCount(event);
		},
		"listeners": function(event: string) {
			return emitter.listeners(event);
		},
		"rawListeners": function(event: string) {
			return emitter.rawListeners(event);
		},
		"prependListener": function(event: string, listener: EventListener) {
			emitter.prependListener(event, listener);

			return stream;
		},
		"prependOnceListener": function(event: string, listener: EventListener) {
			emitter.prependOnceListener(event, listener);

			return stream;
		},
		"eventNames": function() {
			return emitter.eventNames();
		},
		"pause": function() {
			return stream;
		},
		"resume": function() {
			return stream;
		},
		"setEncoding": function(_encoding: string) {
			return stream;
		},
    // Default write implementation (no-op for readable streams)
		"write": function(_data: string | Buffer, _encoding?: string, callback?: () => void) {
			if (callback) {
				queueMicrotask(callback);
			}

			return true;
		},
		"end": function(_data?: string, callback?: () => void) {
			if (callback) {
				queueMicrotask(callback);
			}
		},
    // Default read implementation (for stdin)
		"read": function() {
			return null;
		},
		"setRawMode": function(_mode: boolean) {
			return stream;
		}
	};

  // Override write for actual writable streams
	if (isWritable && writeImpl) {
		stream.write = (data: string | Buffer, _encoding?: string, callback?: () => void) => {
			const result = writeImpl(typeof data === "string"
				? data
				: data.toString());

			if (callback) {
				queueMicrotask(callback);
			}

			return result;
		};
	}

	return stream;
}

// Node's nextTick queue, one for the worker as Node has one for its process: what the host called in the program runs its
// ticks as it returns, before the promise jobs it queued (runTicks). A tick queued where nothing runs them, in a promise
// job, runs as a microtask instead, so it runs after what's queued already where Node's would run after every job.
const ticks: (() => void)[] = [];

export function runTicks(): void {
	while (ticks.length > 0) {
		ticks.shift()();
	}
}

export function createProcess(options?: {
	"cwd"?: string;
	"env"?: ProcessEnv;
	"argv"?: string[];
	"onExit"?: (code: number) => void;
	"onStdout"?: (data: string) => void;
	"onStderr"?: (data: string) => void;
}): Process {
	let currentDir = options?.cwd || "/";
	const env: ProcessEnv = {
		"NODE_ENV": "development",
		"PATH": "/usr/local/bin:/usr/bin:/bin",
		"HOME": "/",
		...options?.env
	};

  // Create an EventEmitter for process events
	const emitter = new EventEmitter();
	const startTime = Date.now();

	const proc: Process = {
		"env": env,

		"cwd": function() {
      // Debug: Log cwd calls (limited to first 5)
			if (!proc._cwdCallCount) {
				proc._cwdCallCount = 0;
			}

			proc._cwdCallCount += 1;
			if (proc._cwdCallCount <= 5 || proc._cwdCallCount % 100 === 0) {
				console.log(`[process] cwd() called (${proc._cwdCallCount}x), returning:`, currentDir);
			}

			return currentDir;
		},

		"chdir": function(directory: string) {
			console.log("[process] chdir called:", directory, "from:", currentDir);
			if (!directory.startsWith("/")) {
				directory = currentDir + "/" + directory;
			}

			currentDir = directory;
			console.log("[process] chdir result:", currentDir);
		},

		"platform": "linux", // Pretend to be linux for better compatibility
		"version": "v20.0.0",
		"versions": { "node": "20.0.0", "v8": "11.3.244.8", "uv": "1.44.2" },
		// (it compiles a .ts file it loads, as Node does in its "transform" mode, so ESLint imports a .ts config itself under
		// unstable_native_nodejs_ts_config, without jiti)
		"features": { "typescript": "transform" },

		"argv": options?.argv ?? ["node", "/index.js"],
		"argv0": "node",
		"execPath": "/usr/local/bin/node",
		"execArgv": [],

		"pid": 1,
		"ppid": 0,

		"exit": function(code = 0) {
			emitter.emit("exit", code);
			if (options?.onExit) {
				options.onExit(code);
			}

			throw new Error(`Process exited with code ${code}`);
		},

		"nextTick": function(callback, ...args) {
			ticks.push(function() {
				callback(...args);
			});

			if (ticks.length === 1) {
				queueMicrotask(runTicks);
			}
		},

		"stdout": createProcessStream(true, (data: string) => {
			if (options?.onStdout) {
				options.onStdout(data);
			} else {
				console.log(data);
			}

			return true;
		}) as ProcessWritableStream,

		"stderr": createProcessStream(true, (data: string) => {
			if (options?.onStderr) {
				options.onStderr(data);
			} else {
				console.error(data);
			}

			return true;
		}) as ProcessWritableStream,

		"stdin": createProcessStream(false),

		"hrtime": Object.assign(
			function hrtime(time?: [number, number]): [number, number] {
				const now = performance.now();
				const seconds = Math.floor(now / 1000);
				const nanoseconds = Math.floor((now % 1000) * 1e6);

				if (time) {
					const diffSeconds = seconds - time[0];
					const diffNanos = nanoseconds - time[1];

					return [diffSeconds, diffNanos];
				}

				return [seconds, nanoseconds];
			},
			{
				"bigint": (): bigint => BigInt(Math.floor(performance.now() * 1e6))
			}
		),

		"memoryUsage": function() {
      // Return mock values since we can't access real memory in browser
			return {
				"rss": 50 * 1024 * 1024,
				"heapTotal": 30 * 1024 * 1024,
				"heapUsed": 20 * 1024 * 1024,
				"external": 1 * 1024 * 1024,
				"arrayBuffers": 0
			};
		},

		"uptime": function() {
			return (Date.now() - startTime) / 1000;
		},

		"cpuUsage": function() {
			return { "user": 0, "system": 0 };
		},

    // EventEmitter methods - delegate to emitter but return proc for chaining
		"on": function(event: string, listener: EventListener): Process {
			emitter.on(event, listener);

			return proc;
		},

		"once": function(event: string, listener: EventListener): Process {
			emitter.once(event, listener);

			return proc;
		},

		"off": function(event: string, listener: EventListener): Process {
			emitter.off(event, listener);

			return proc;
		},

		"emit": function(event: string, ...args: unknown[]): boolean {
			return emitter.emit(event, ...args);
		},

		"addListener": function(event: string, listener: EventListener): Process {
			emitter.addListener(event, listener);

			return proc;
		},

		"removeListener": function(event: string, listener: EventListener): Process {
			emitter.removeListener(event, listener);

			return proc;
		},

		"removeAllListeners": function(event?: string): Process {
			emitter.removeAllListeners(event);

			return proc;
		},

		"listeners": function(event: string): EventListener[] {
			return emitter.listeners(event);
		},

		"listenerCount": function(event: string): number {
			return emitter.listenerCount(event);
		},

		"prependListener": function(event: string, listener: EventListener): Process {
			emitter.prependListener(event, listener);

			return proc;
		},

		"prependOnceListener": function(event: string, listener: EventListener): Process {
			emitter.prependOnceListener(event, listener);

			return proc;
		},

		"eventNames": function(): (string | symbol)[] {
			return emitter.eventNames();
		},

		"setMaxListeners": function(count: number): Process {
			emitter.setMaxListeners(count);

			return proc;
		},

		"getMaxListeners": function(): number {
			return emitter.getMaxListeners();
		}
	};

	return proc;
}

// Default process instance
export const process = createProcess();

export default process;
