/**
 * Node.js process shim
 * Provides minimal process object for browser environment
 * Process is an EventEmitter in Node.js
 */

import { EventEmitter } from "node:events";
import { clearLine, clearScreenDown, cursorTo, moveCursor } from "node:readline";
import { Readable } from "node:stream";
import { carried } from "./async_hooks";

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

// The terminal a program runs in: which of its streams are the terminal, not a pipe or a file, and how many columns and
// rows it has. `raw` is told whether each key is the program's as it's typed (setRawMode), or a line once it's entered.
export interface Terminal { "columns": number; "rows": number; "reads": boolean; "writes": boolean; "raw": (mode: boolean) => void }

interface ProcessWritableStream extends ProcessStream {
	"columns"?: number;
	"rows"?: number;
	"write": (data: string | Uint8Array, encoding?: string | (() => void), callback?: () => void) => boolean;
	"end"?: (data?: string | Uint8Array | (() => void), callback?: () => void) => void;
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
	"stdin": Readable & { "isTTY": boolean; "isRaw": boolean; "setRawMode": (mode: boolean) => Readable };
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
}

// Helper to create a stream-like object with EventEmitter methods
function createProcessStream(writeImpl: (data: string) => boolean): ProcessWritableStream {
	const emitter = new EventEmitter();
	// (bytes are the text they encode, a character split across two writes too)
	const decoder = new TextDecoder();

	const stream: ProcessWritableStream = {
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
		"write": function(data, encoding, callback) {
			const result = writeImpl(typeof data === "string"
				? data
				: decoder.decode(data, { "stream": true }));
			const written = typeof encoding === "function"
				? encoding
				: callback;

			if (written !== undefined) {
				queueMicrotask(written);
			}

			return result;
		},
		"end": function(data, callback) {
			if (typeof data === "function") {
				queueMicrotask(data);

				return;
			}

			if (data !== undefined && data !== null) {
				stream.write(data);
			}

			if (callback !== undefined) {
				queueMicrotask(callback);
			}
		}
	};

	return stream;
}

// A stream that's a terminal, as Node's tty.WriteStream is one. (the editor's shows every color)
function onTerminal(stream: ProcessWritableStream, { columns, rows, writes }: Terminal): ProcessWritableStream {
	const screen = stream as unknown as NodeJS.WritableStream;

	return writes
		? Object.assign(stream, {
			"isTTY": true,
			"columns": columns,
			"rows": rows,
			"getWindowSize": () => [stream.columns, stream.rows],
			"getColorDepth": () => 24,
			"hasColors": (count: unknown = 16) => typeof count !== "number" || count <= 2 ** 24,
			"cursorTo": (x: number, y?: number | (() => void), written?: () => void) => cursorTo(screen, x, y as number, written),
			"moveCursor": (dx: number, dy: number, written?: () => void) => moveCursor(screen, dx, dy, written),
			"clearLine": (direction: -1 | 0 | 1, written?: () => void) => clearLine(screen, direction, written),
			"clearScreenDown": (written?: () => void) => clearScreenDown(screen, written)
		})
		: stream;
}

// The terminal is another size: its streams say so, as Node's do.
export function resized(process: Process, { columns, rows }: Pick<Terminal, "columns" | "rows">): void {
	for (const stream of [process.stdout, process.stderr]) {
		if (stream.isTTY) {
			Object.assign(stream, { "columns": columns, "rows": rows });
			stream.emit("resize");
		}
	}

	process.emit("SIGWINCH", "SIGWINCH");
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
	"terminal"?: Terminal;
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
	let exiting = false;

	const proc: Process = {
		"env": env,

		"cwd": function() {
			return currentDir;
		},

		"chdir": function(directory: string) {
			if (!directory.startsWith("/")) {
				directory = currentDir + "/" + directory;
			}

			currentDir = directory;
			console.log("[process] chdir result:", currentDir);
		},

		"platform": "linux", // Pretend to be linux for better compatibility
		"version": "v24.23.0",
		"versions": { "node": "24.23.0", "v8": "13.6.233.17-node.66", "uv": "1.52.1" },
		// (it compiles a .ts file it loads, as Node does in its "transform" mode, so ESLint imports a .ts config itself under
		// unstable_native_nodejs_ts_config, without jiti)
		"features": { "typescript": "transform" },

		"argv": [
			...options?.argv ?? ["node", "/index.js"]
		],
		"argv0": "node",
		"execPath": "/usr/local/bin/node",
		"execArgv": [],

		"pid": 1,
		"ppid": 0,

		// (once: a listener of "exit" that exits, or sets its code, only changes what it exits with)
		"exit": function(code) {
			if (code !== undefined) {
				proc.exitCode = code;
			}

			proc.exitCode ??= 0;

			if (!exiting) {
				exiting = true;
				emitter.emit("exit", proc.exitCode);
				options?.onExit?.(Number(proc.exitCode));
			}

			throw new Error(`Process exited with code ${proc.exitCode}`);
		},

		"nextTick": function(callback, ...args) {
			const kept = carried(callback);

			ticks.push(function() {
				kept(...args);
			});

			if (ticks.length === 1) {
				queueMicrotask(runTicks);
			}
		},

		"stdout": createProcessStream((data: string) => {
			if (options?.onStdout) {
				options.onStdout(data);
			} else {
				console.log(data);
			}

			return true;
		}),

		"stderr": createProcessStream((data: string) => {
			if (options?.onStderr) {
				options.onStderr(data);
			} else {
				console.error(data);
			}

			return true;
		}),

		// (a stream, as Node's is: what the host pushes waits for the program to read it, and its end comes once it has)
		"stdin": Object.assign(new Readable({
			"read": () => undefined
		}), {
			"isTTY": options?.terminal?.reads === true,
			"isRaw": false,
			"setRawMode": function(mode: boolean) {
				proc.stdin.isRaw = mode;

				if (proc.stdin.isTTY) {
					options.terminal.raw(mode);
				}

				return proc.stdin;
			}
		}),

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

	if (options?.terminal !== undefined) {
		onTerminal(proc.stdout, options.terminal);
		onTerminal(proc.stderr, options.terminal);
	}

	return proc;
}

// Default process instance
export const process = createProcess();

export default process;
