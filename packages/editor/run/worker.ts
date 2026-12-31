/// <reference types="vite/client" />
import type { AskEvent, ValuesEvent } from "@brianjenkins94/editor-api";
import type { Call, Fork, Here, Run, Starting, Without } from "@brianjenkins94/tsval";
import type { Effect, RanTest } from "@brianjenkins94/util/silo/evidence";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type { ChildSaid, ChildStart, Spawned, Terminal } from "almostnode/runtime";
import type { Wanted } from "../npm/install";
import type { RealmAnswer, Took } from "../shared/coverage";
import type { WorkspaceChange } from "../shared/workspace-changes";
import type { Answered, Asked, Gate } from "./gate";
import type { Answer, Breakpoint, Breakpoints } from "./paused";
import type { Begun, Written } from "./thread";
import type { ThreadHeard, ThreadSays } from "./thread-says";
import type { Values } from "./values";
import type { Pages } from "./vite-pages";
import { createHub, requestOnce, serve } from "@brianjenkins94/hub";
import { createArchReporter } from "@brianjenkins94/observability";
import playwrightTest from "@brianjenkins94/playwright/playwright-test?raw";
import playwright from "@brianjenkins94/playwright/playwright?raw";
import { configure, defaultContext, fs, InMemory } from "@zenfs/core";
import { emitChange } from "@zenfs/core/vfs/watchers";
import nodeTest from "almostnode/node-test?raw";
import { version as esbuildVersion } from "esbuild-wasm/package.json";
import { observeStores } from "../shared/architecture-zenfs";
import { askRealms, watchRealms } from "../shared/coverage";
import { evaluatedIn } from "../shared/evaluated";
import { callerFs, fsCaller } from "../shared/fs-caller";
import { createSampler } from "../shared/sampler";
import { sharedMount } from "../shared/shared-mount";
import { isTestFile } from "../shared/test-selection";
import { watchWorkspaceStore, WORKSPACE_CHANGED } from "../shared/workspace-changes";
import { channeled } from "./channel";
import { decidedWorld, decideShared } from "./decided";
import { parseEnv } from "./env";
import esbuild from "./esbuild.ts?raw";
import { Request, Response } from "./fetch";
import { argumentsOf, effectsOf, resolved } from "./gate";
import { breaksSince, CONTINUE, DECIDE, decided, hitsMet, pause, PAUSE, shown, STEP_BACK, STEP_INTO, STEP_OVER, WAITING } from "./paused";
import { editorPlaywright } from "./playwright-host";
import { serveFolder } from "./serve-folder";
import { anySite } from "./sites";
import { serveSockets } from "./sockets";
import { reply } from "./thread-says";
import { createUnderway } from "./underway";
import { batchValues } from "./values";
import { servingPages } from "./vite-pages";
import vite from "./vite.ts?raw";
import wrangler from "./wrangler.ts?raw";

const evidence = (globalThis as { "__evidence"?: { "ran": () => RealmAnswer["ran"]; "versions": (ran: RealmAnswer["ran"]) => RealmAnswer["versions"]; "quiet": () => void } }).__evidence;

// (all this worker counts is its run's, and goes with it: a spec or a command running meanwhile mustn't take it as theirs)
evidence?.quiet();

// (whoever started it knows then that it loaded: what it says after is on its port)
postMessage({ "loaded": true });

// What the run starts with: the file, its arguments, what's imported before it (Node's --import) and Node's other
// arguments it was given (as `--test-reporter`, which node:test reads), the workspace's buffer, its port, and for
// the debugger, its breakpoints (lines from 0, by file), the word it continues the program with, and the policy its
// calls are decided by (F-58), as a live run's if it's one (D-17).
export interface Started {
	"path": string;
	"args"?: string[];
	"imports"?: string[];
	"execArgv"?: string[];
	// (what the shell that started it exports, as a process started from one has)
	"env"?: Record<string, string>;
	"cwd": string;
	"buffer": SharedArrayBuffer;
	"breakpoints": Breakpoints;
	"control": SharedArrayBuffer;
	// (the breakpoints, as they're set while it runs)
	"breaks": SharedArrayBuffer;
	// (what the run says, and what's said to it after this)
	"port": MessagePort;
	"policy": Policy;
	"live"?: boolean;
	// (what a server of its own serves is the run's, if the run is kept)
	"pages"?: Pages;
	// (the terminal it runs in, if it does)
	"terminal"?: Omit<Terminal, "raw">;
	// (whether another program forked it, with a channel between them)
	"channel"?: boolean;
	// (the tab's name, where the page has heard it, which its servers are reached by)
	"tab"?: string;
	// (a run that's only tried, whole or without some statements, to see what its tests notice, F-125, and ended once it has
	// started `most` of them)
	"trial"?: { "without"?: Without[]; "most"?: number };
	// (0 until the workspace's package.json files are resolved, then 1)
	"synced": SharedArrayBuffer;
	// (what the session's runs share: its packages from npm and the code almostnode made ready to run, D-7)
	"store": SharedArrayBuffer;
	"disk": SharedArrayBuffer;
	// (os.tmpdir(), which the session's runs share, as a machine's processes do, so node run on a file a test wrote there
	// finds it)
	"tmp": SharedArrayBuffer;
}

// Where the program stopped, the statement about to run and the calls that led there, innermost first, and why: a
// breakpoint there, a step that ended there, Pause, what it threw there, or a call the policy asks about, and what it
// asks. `back` is true when Step Back can go to the stop before, or says why it can't.
export interface Paused { "calls": Call[]; "reason": "breakpoint" | "step" | "pause" | "exception" | "capability"; "back": true | string; "ask"?: AskEvent; "thrown"?: Thrown; "thread"?: AskingThread }

// A thread that asked and waits (D-73), the program going on beside it: what answers it, and when it's gone.
export interface AskingThread { "answers": (answered: Answered & { "policy"?: Policy }) => void; "gone": Promise<void> }

export interface Thrown { "name": string; "message": string; "stack"?: string; "caught": boolean }

// (what the program logs is a line; what a package writes, to its console or process.stdout, is written as it is)
export type Said = { "log": string } | { "write": string; "stream": "out" | "err" } | { "paused": Paused } | { "answer": Answer } | { "values": ValuesEvent } | { "listening": number } | { "raw": boolean } | { "wrote": WorkspaceChange[] } | ThreadStarted | { "threadEnded": number } | { "hub": unknown } | Spawning | Childing | Channeled | Fetching | Ended;

// A thread the program starts (D-27), by its number: what it begins with, for the host to start it, as no worker starts
// while the one that made it waits, and the calls that started it, where what it asks is asked (D-73).
export interface ThreadStarted { "thread": number; "begins": Omit<Begun, "port">; "calls": Call[] }

// (it couldn't load, or left something uncaught)
interface ThreadFailed { "threadFailed": number; "message": string }

// What a thread says that's the page's to hear, and is told.
export interface Threading { "thread": number; "threadSaid": Exclude<ThreadSays, { "wrote": unknown } | { "asks": unknown }> | { "asks": Asked; "reply": number } }
export interface ThreadTold { "thread": number; "tells": ThreadHeard }

// A command as the program starts it, node or another: its name, arguments, directory, environment and input, and where
// the workbench writes what it came to (Spawned, as JSON after its length), then sets the first word, which this worker
// waits on.
export interface Spawning { "spawn": ChildStart; "reply": SharedArrayBuffer }

// A child the program goes on beside, by its number: started, typed to, sent to on its channel, or stopped; and what the
// workbench says of it.
export type Childing = { "child": number } & ({ "start": ChildStart } | { "type": string | null } | { "send": unknown } | { "disconnect": true } | { "kill": true });

export interface ChildHeard { "child": number; "heard": ChildSaid }

// What a program that another forked sends it on their channel, and is sent; and that one of them left it.
export type Channeled = { "channeled": unknown } | { "unchanneled": true };

// (a package's tree, fetched into the store by the workbench while the run waits on `done`)
export interface Fetching { "fetch": Wanted[]; "done": SharedArrayBuffer }

// (the most a child's answer can hold: what it printed)
const ANSWER_BYTES = 64 * 1024 * 1024;

// What the program ran and what went through its sites, the editor's own code that ran it (this worker's counts, all the
// run's: it's started for the run), and the message of what the program threw if it threw, and the statement it was
// running then (`at`, its line from 0), or the code it exited with. What was typed in its terminal that it never read is
// `unread`. A test file's tests are each said with how they came
// out.
export interface Ended { "ran": Run["ran"]; "covered": Run["covered"]; "observed": Run["observed"]; "took": Took[]; "counted": RealmAnswer["ran"]; "versions": RealmAnswer["versions"]; "effects": Effect[]; "error"?: string; "at"?: { "file": string; "line": number }; "exit"?: number; "tests"?: Tested[]; "room"?: number; "unread"?: string }

// A node:test test, by its titles, outermost first, how it came out, and the program's lines it ran (by file, from 0),
// its hooks' and subtests' included; and what each page it drove ran, by its files' paths in the workspace.
export interface Tested { "titles": string[]; "outcome": RanTest["outcome"]; "ms": number; "ran"?: Run["ran"]; "pages"?: RealmAnswer[] }

// What's typed to the program, its stdin: a line, or a key where it asked for each (`raw`), or null for its end (Ctrl-D).
export interface Typed { "typed": string | null }

// Its terminal, another size.
export interface Resized { "resized": Pick<Terminal, "columns" | "rows"> }

// Skip Waits switched on or off (F-47).
export interface Skipping { "skipWaits": boolean }

// What a program threw, and what caused it, as Node prints them: a fetch that failed says why in its cause alone.
function thrownText(error: unknown): string {
	if (!(error instanceof Error)) {
		return JSON.stringify(error);
	}

	return error.cause instanceof Error
		? `${error.message}\n[cause]: ${thrownText(error.cause)}`
		: error.message;
}

// How the run ended: with the code the program exited with, as Node's does, not the error almostnode throws to stop
// it; with what it threw; or, a test file's, 1 if a test failed, as `node --test` does. One that ends on its own exits
// with the process.exitCode it set, as a command line that failed does.
function endOf(ended: Ended, result: Pick<Run, "error">, exited: number | undefined, at: Ended["at"] | undefined, exitCode: number | undefined): Ended {
	if (exited !== undefined) {
		return { ...ended, "exit": exited };
	}

	if ("error" in result) {
		return {
			...ended,
			...at === undefined
				? {}
				: {
						"at": { "file": at.file, "line": at.line }
					},
			"error": thrownText(result.error)
		};
	}

	if (ended.tests === undefined) {
		return exitCode === undefined
			? ended
			: { ...ended, "exit": exitCode };
	}

	return {
		...ended,
		"exit": ended.tests.some((test) => test.outcome === "fail")
			? 1
			: exitCode ?? 0
	};
}

// (the code a program set as process.exitCode, if it set one)
function exitCodeOf(process: { "exitCode"?: number | string | null }): number | undefined {
	return process.exitCode === undefined || process.exitCode === null
		? undefined
		: Number(process.exitCode);
}

// (set by the message that starts it, before anything is said)
let port: MessagePort | undefined;

function say(said: Said, transfer: Transferable[] = []): void {
	port.postMessage(said, transfer);
}

// What a package replaces on this worker's global object for the program, as node:test's mock.timers replaces the timers
// and Date, which the program has of its own.
const FOLLOWED = [
	"setTimeout",
	"clearTimeout",
	"setInterval",
	"clearInterval",
	"setImmediate",
	"clearImmediate",
	"Date"
];

// The program's global object is the one its packages see, as a Node process has one: what it sets or deletes on
// globalThis, or Node's global, is set on this worker's too, where a package reads it, as a test's stand-in for fetch
// is. Its free names still read its own record, as quickly as before, but for one a package has replaced on this
// worker's since the run began, which the program reads from then on, as it would in Node.
function sharedGlobal(own: Record<string, unknown>): Record<string, unknown> {
	for (const name of FOLLOWED.filter((each) => Object.hasOwn(own, each) || each in globalThis)) {
		const began = Reflect.get(globalThis, name);
		let value = Object.hasOwn(own, name)
			? own[name]
			: began;

		Object.defineProperty(own, name, {
			"configurable": true,
			"enumerable": true,
			"get": function() {
				const now = Reflect.get(globalThis, name);

				return now === began
					? value
					: now;
			},
			"set": function(to) {
				value = to;
			}
		});
	}

	const global = new Proxy(own, {
		"set": function(target, key, value) {
			Reflect.set(globalThis, key, value);

			return Reflect.set(target, key, value);
		},
		"deleteProperty": function(target, key) {
			Reflect.deleteProperty(globalThis, key);

			return Reflect.deleteProperty(target, key);
		}
	});

	own["globalThis"] = global;
	own["global"] = global;

	return own;
}

// Node's Request keeps every header it's given, where a browser's drops those a page may not set, as User-Agent and the
// Sec- ones: a server's test asks with them (site's gate.ts). A Headers of its own keeps them.
class NodeRequest extends Request {
	public constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input, init);
		Object.defineProperty(this, "headers", {
			"value": new Headers(init?.headers ?? (input instanceof Request
				? input.headers
				: undefined))
		});
	}
}

// (this worker is the run's, so its Request is the program's and its packages', as Node's is)
globalThis.Request = NodeRequest;

// Node's globals beyond JavaScript's own, process, Buffer and its timers: each the program gets as this worker has it.
const HOST_GLOBALS = [
	"queueMicrotask",
	"structuredClone",
	"WebAssembly",
	"atob",
	"btoa",
	"crypto",
	"Crypto",
	"CryptoKey",
	"SubtleCrypto",
	"performance",
	"Performance",
	"PerformanceEntry",
	"PerformanceMark",
	"PerformanceMeasure",
	"PerformanceObserver",
	"PerformanceObserverEntryList",
	"PerformanceResourceTiming",
	"navigator",
	"Navigator",
	"URL",
	"URLSearchParams",
	"URLPattern",
	"DOMException",
	"AbortController",
	"AbortSignal",
	"Event",
	"EventTarget",
	"CustomEvent",
	"MessageEvent",
	"CloseEvent",
	"TextEncoder",
	"TextDecoder",
	"TextEncoderStream",
	"TextDecoderStream",
	"CompressionStream",
	"DecompressionStream",
	"ReadableStream",
	"ReadableStreamDefaultReader",
	"ReadableStreamBYOBReader",
	"ReadableStreamBYOBRequest",
	"ReadableByteStreamController",
	"ReadableStreamDefaultController",
	"WritableStream",
	"WritableStreamDefaultController",
	"WritableStreamDefaultWriter",
	"TransformStream",
	"TransformStreamDefaultController",
	"ByteLengthQueuingStrategy",
	"CountQueuingStrategy",
	"MessageChannel",
	"MessagePort",
	"Blob",
	"File",
	"FormData",
	"Headers",
	"Request",
	"Response",
	"fetch",
	"WebSocket"
];

// The rest of Node's console, each a stub until a run calls it: a package can bind them all as it loads, as almostnode's
// runtime.ts does.
const UNBUILT_CONSOLE = Object.fromEntries([
	"Console",
	"assert",
	"clear",
	"context",
	"count",
	"countReset",
	"createTask",
	"dir",
	"dirxml",
	"group",
	"groupCollapsed",
	"groupEnd",
	"profile",
	"profileEnd",
	"table",
	"time",
	"timeEnd",
	"timeLog",
	"timeStamp",
	"trace"
].map((name) => [
	name,
	function() {
		throw new Error(`console.${name} is not yet implemented.`);
	}
]));

// Node's BroadcastChannel reaches the threads of its process, and a run is a process of its own: the program's channels
// are named for its worker, so it doesn't hear the editor's, as coverage's, nor they it.
const PROCESS = crypto.randomUUID();

class ProcessChannel extends BroadcastChannel {
	public constructor(name: string) {
		super(PROCESS + "/" + name);
	}

	public override get name(): string {
		return super.name.slice(PROCESS.length + 1);
	}
}

// Each value the program makes, for the Margin (D-14).
function valuesSaid(): Values {
	return batchValues(function(each) {
		say({ "values": each });
	}, (file) => fs.readFileSync(file, "utf8"));
}

// Whether the run's waits are skipped, as the debugger switches it while the program runs, before its run starts too,
// and what switches the run's.
let skipWaits = false;
let skip: ((skips: boolean) => void) | undefined;

// What's typed to the program, kept until its stdin is there: a pipe's input is sent as the run starts, before this
// worker has mounted what the program reads.
const typedEarly: Typed["typed"][] = [];
let type: ((typed: Typed["typed"]) => void) | undefined;

// (its terminal's size, if it changed before there was a program to tell)
let sized: Resized["resized"] | undefined;
let resize: ((size: Resized["resized"]) => void) | undefined;

// What hears each child the program started and hasn't seen end.
const childHeard = new Map<number, (said: ChildSaid) => void>();

// What the program that forked this one sends it, kept until its process is there.
const channelEarly: Channeled[] = [];
let channelHeard: ((message: Channeled) => void) | undefined;

// What's said on the hub to the run, kept until the run's own is linked.
const hubEarly: unknown[] = [];
let hubHeard: ((message: unknown) => void) | undefined;

const threadFailed = new Map<number, (message: string) => void>();

function told(event: MessageEvent) {
	const message = event.data as Channeled | ChildHeard | Resized | Skipping | ThreadFailed | Typed | { "hub": unknown };

	if ("skipWaits" in message) {
		skipWaits = message.skipWaits;
		skip?.(message.skipWaits);
	} else if ("typed" in message) {
		if (type === undefined) {
			typedEarly.push(message.typed);
		} else {
			type(message.typed);
		}
	} else if ("resized" in message) {
		sized = message.resized;
		resize?.(message.resized);
	} else if ("heard" in message) {
		childHeard.get(message.child)?.(message.heard);
	} else if ("threadFailed" in message) {
		threadFailed.get(message.threadFailed)?.(message.message);
	} else if ("channeled" in message || "unchanneled" in message) {
		if (channelHeard === undefined) {
			channelEarly.push(message);
		} else {
			channelHeard(message);
		}
	} else if (hubHeard === undefined) {
		hubEarly.push(message.hub);
	} else {
		hubHeard(message.hub);
	}
}

// (the browser's own, which what the editor loads is fetched by: the global one is decided, as the program's)
const ownFetch = globalThis.fetch.bind(globalThis);

async function wasmAt(url: string): Promise<ArrayBuffer> {
	return (await ownFetch(url)).arrayBuffer();
}

const ESBUILD = "/editor/node_modules/esbuild";
let esbuildStarted: Promise<typeof import("esbuild-wasm/esm/browser")> | undefined;

// esbuild's WebAssembly, on this thread, reading `files`, the run's: it takes the global fs as it starts, and puts its own
// stdio on it (D-52).
function esbuildOn(files: typeof import("node:fs")): Promise<typeof import("esbuild-wasm/esm/browser")> {
	esbuildStarted ??= (async function() {
		const [browser, { "default": wasmURL }] = await Promise.all([
			import("esbuild-wasm/esm/browser"),
			import("esbuild-wasm/esbuild.wasm?url")
		]);

		const { read, write } = files;
		const own = { ...files };

		// (it hears and answers over its stdio, read and writeSync of its own that know no other file: what it writes to 1 and
		// 2 goes to that writeSync, and what it reads from a file to the run's fs)
		own.write = function(fd: number, bytes: Uint8Array, offset: number, length: number, position: number | null, callback: (error: Error | null, count?: number) => void) {
			if (fd === 1 || fd === 2) {
				callback(null, own.writeSync(fd, bytes.subarray(offset, offset + length)));
			} else {
				write(fd, bytes, offset, length, position, callback);
			}
		} as typeof write;
		Object.assign(globalThis, { "fs": own });
		await browser.initialize({ "wasmModule": await WebAssembly.compile(await wasmAt(wasmURL)), "worker": false });

		const heard = own.read;

		own.read = function(fd: number, ...rest: [Uint8Array, number, number, number | null, (error: Error | null, count?: number) => void]) {
			(fd === 0
				? heard
				: read)(fd, ...rest);
		} as typeof read;

		return browser;
	})();

	return esbuildStarted;
}

// Its memory, 1.7 GB after a build of ESLint's bundle, is let go: the next build starts it again.
async function esbuildOff(): Promise<void> {
	const browser = await esbuildStarted;

	esbuildStarted = undefined;
	Reflect.deleteProperty(globalThis, "fs");
	await browser.stop();
}

// The program runs here, in a worker of its own, so one that doesn't end can be stopped, on the run host's copy of the
// workspace (D-51).
addEventListener("message", async function(event: MessageEvent) {
	const { path, args = [], imports = [], execArgv = [], "env": exported = {}, cwd, buffer, breakpoints, control, "breaks": breaksSet, policy, trial, channel, tab, terminal, "pages": servedPages, "live": saved, synced, store, disk, tmp } = event.data as Started;
	const live = saved === true || trial !== undefined;

	port = (event.data as Started).port;
	port.onmessage = told;

	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": sharedMount(buffer),
			"/tmp": sharedMount(tmp)
		}
	});
	// (node:test, as the spec runner has it, F-25: a package's, so its output is the program's)
	fs.mkdirSync("/editor");
	fs.writeFileSync("/editor/node-test.ts", nodeTest);
	// (@playwright/test, as the spec runner has it: its pages are preview windows, which the shell drives over the hub)
	fs.writeFileSync("/editor/playwright-test.ts", playwrightTest);
	// (playwright's chromium: a browser launched is the preview windows, as a spec's page is, D-28)
	fs.writeFileSync("/editor/playwright.ts", playwright);
	// (wrangler and cloudflare:workers: the API's Worker, run in this worker, D-25)
	fs.writeFileSync("/editor/wrangler.ts", wrangler);
	// (esbuild, in a node_modules of the editor's, so what it does is decided as a package's is: D-52)
	fs.mkdirSync(ESBUILD, { "recursive": true });
	fs.writeFileSync(`${ESBUILD}/package.json`, JSON.stringify({ "name": "esbuild", "version": esbuildVersion }));
	fs.writeFileSync(`${ESBUILD}/index.ts`, esbuild);
	// (vite, as a vite.config.ts imports it: F-54)
	fs.writeFileSync("/editor/vite.ts", vite);

	const linked = createHub({ "id": "run" });

	const { ready } = linked.link({
		"send": function(message) {
			say({ "hub": message });
		},
		"listen": function(heard) {
			hubHeard = heard;

			for (const message of hubEarly.splice(0)) {
				heard(message);
			}

			return function() {
				hubHeard = undefined;
			};
		}
	});

	// What the program reads and writes in the workspace, reported as the workbench's is (F-71). Not observe(): it would
	// tap the program's console.
	const reporter = createArchReporter(linked);

	// (the program's own calls, named under the gate, and the rest what tsval and almostnode read to run it)
	observeStores(reporter, defaultContext.mounts.get("/workspace"), true, () => fsCaller() ?? "runtime");
	// What the program writes is the workspace's, as the workbench's own writes are: saved, and shown (F-17). (each
	// as it's made, so what a program that's stopped wrote is told too: the two copies would differ for good, D-51)
	for (const folder of ["/workspace", "/tmp"]) {
		watchWorkspaceStore(defaultContext.mounts.get(folder), folder, () => undefined, undefined, function(changes) {
			say({ "wrote": changes });
		});
	}

	// What the editor or another run changes is told to what watches here, as ZenFS tells what this run changes itself.
	linked.subscribe(WORKSPACE_CHANGED, function(changes) {
		for (const { path, type } of changes as WorkspaceChange[]) {
			emitChange(defaultContext, type === "changed"
				? "change"
				: "rename", path);
		}
	});

	// What the editor's wrangler is handed (D-25): sql.js for its D1, its wasm where this worker's bundle keeps it; a
	// Worker's main required into modules of its own, as workerd loads it; and each console call a package makes, as
	// workerd's logs are its Worker's console. The program sees it too, as wrangler's own test runs as one.
	const wranglerHost = {
		"sqlite": async function() {
			const { "default": initSqlJs } = await import("sql.js");
			const { "default": wasm } = await import("sql.js/dist/sql-wasm-browser.wasm?url");

			return initSqlJs({
				"wasmBinary": await wasmAt(wasm)
			});
		},
		"worker": undefined as ((main: string) => unknown) | undefined,
		"console": new Set<(method: string, values: unknown[]) => void>()
	};

	// (the realms started while the program runs: the pages its tests drive)
	const pages = watchRealms();

	// (the run's Request and Response keep every header, as Node's do: a program and the packages it loads see them)
	Object.assign(globalThis, {
		"__editorPlaywright": editorPlaywright(linked, async () => pagesRan(), async (path) => fs.promises.readFile(resolved(packages.getProcess().cwd(), path))),
		"__editorWrangler": wranglerHost,
		"__editorEsbuild": { "version": esbuildVersion, "on": esbuildOn, "off": esbuildOff },
		"Request": Request,
		"Response": Response
	});

	// (where the program's time goes: started before what runs the program loads, as a program that never waits would be done
	// before it came)
	const sampler = createSampler();

	// (TypeScript is 9 MB: it loads when a file is run, in the worker that runs it)
	const [{ Halt, run, standIn, timers }, { answeringAs, clientWith, loopback, loopbackWebSocket, keep, letGo, onCarrying, resized, runTicks, Runtime, setChildHost, setServerCloseCallback, setServerListenCallback, setThreads, StartsSmall, stores, timersSet, wasiFiles, wasiOver }, { baselineOf, compiledIn, installer }, { Store }, { Disk }, { instrument }, { preludeOf }] = await Promise.all([
		import("@brianjenkins94/tsval"),
		import("almostnode/runtime"),
		import("../npm/install"),
		import("../npm/store"),
		import("../npm/disk"),
		import("almostnode/instrument"),
		import("../shared/evidence-runtime")
	]);

	WebAssembly.Memory = StartsSmall;
	const shared = new Store(store);
	// (each statement's number, as it first starts)
	const started = new Map<Parameters<Starting>[0], number>();

	let begun = 0;

	function starting(place: Parameters<Starting>[0]) {
		begun += 1;

		if (begun > trial?.most) {
			throw new Halt(`It had started ${String(trial.most)} statements, and hadn't ended.`);
		}

		let id = started.get(place);

		if (id === undefined) {
			id = sampler?.numbers(1) ?? 0;
			started.set(place, id);
		}

		if (sampler?.word[0] === 0) {
			sampler.begin(id);
		} else if (sampler !== undefined) {
			sampler.word[0] = id;
		}
	}

	function tookBy(): Took[] {
		const ms = sampler?.took;

		return ms === undefined
			? []
			: [...started].filter(([, id]) => ms[id] > 0).map(([{ file, line, character }, id]) => ({
					"file": file,
					"line": line,
					"character": character,
					"ms": ms[id]
				}));
	}

	// (a server of the run's own, at localhost, answers its fetch and its WebSocket, as Node's loopback reaches it: the
	// program's and its packages' alike, as debug-mcp's sessions.test.ts asks one through the MCP SDK's client)
	const reach = anySite(linked, globalThis.fetch.bind(globalThis));

	const Sockets = globalThis.WebSocket;
	const Loopback = loopbackWebSocket(Sockets);

	// A server of the run's own answers its port's address in this tab too, as a dev server's does, so a preview window
	// reaches it: a launched browser's page going to it, and what that page fetches from it (D-29). (with no timeout: a program
	// that keeps this worker busy past one, as Vite does as it loads, hears of the timeout before the answer already there)
	const tabbed = tab === undefined
		? requestOnce(linked, "virtual.tab", undefined, { "timeoutMs": Infinity }).catch(() => undefined) as Promise<string | undefined>
		: Promise.resolve(tab);
	const unserves = new Map<number, Promise<() => void>>();

	const underway = createUnderway();

	// (what's waited on while a server listens: a run lasts until its last one closes, as Node's process does)
	let unserved: PromiseWithResolvers<void> | undefined;

	setServerListenCallback(function(port, server) {
		function serving(name: string | undefined) {
			if (name === undefined) {
				return () => undefined;
			}

			const unserveSockets = serveSockets(Loopback, name, port);
			const unserve = serve(linked, `virtual.request.${name}.${String(port)}`, async function(asked) {
				const { method, url, headers = {}, body } = asked as { "method"?: string; "url"?: string; "headers"?: Record<string, string>; "body"?: Uint8Array };

				// (a step of a streamed body, or a cancel, which nothing answered here has)
				if (method === undefined || url === undefined) {
					return {};
				}

				const answer = await server.handleRequest(method, url, headers, body as Buffer);

				return {
					"status": answer.statusCode,
					"statusText": answer.statusMessage,
					"headers": answer.headers,
					"cookies": answer.cookies,
					"body": new Uint8Array(answer.body)
				};
			});

			return function() {
				unserveSockets();
				unserve();
			};
		}

		// (the run is a service now, at this port, as a terminal's `node` tells its task)
		say({ "listening": port });
		// (at once where it can be, so it's reached by who hears the program say that it listens)
		unserves.set(port, tab === undefined
			? tabbed.then(serving)
			: Promise.resolve(serving(tab)));
	});
	setServerCloseCallback(function(port) {
		void unserves.get(port)?.then((unserve) => {
			unserve();
		});
		unserves.delete(port);

		if (unserves.size === 0) {
			unserved?.resolve();
			unserved = undefined;
		}
	});

	// Its process.env is the .env in the folder it starts in, as Bun loads one with no flag, so a run needs nothing set up to
	// have it, under what the shell that started it exports.
	const dotenv = `${cwd}/.env`;
	const environment = {
		...fs.existsSync(dotenv)
			? parseEnv(fs.readFileSync(dotenv, "utf8"))
			: {},
		...exported
	};

	// A package or built-in the program imports runs in almostnode, not stepped, reading the workspace as the program does.
	// (started as Node starts a file, so a module asked whether it's the entry, by util's isEntry, is: its inline tests run)
	const packages = new Runtime({
		"cwd": cwd,
		"env": environment,
		"argv": [
			"node",
			// (code given on the command line has no file to say)
			...evaluatedIn(cwd, path) === path
				? [path]
				: [],
			...argumentsOf(policy, path, args, live)
		],
		"onConsole": function(method, values) {
			for (const listener of wranglerHost.console) {
				listener(method, values);
			}

			say({
				"write": printed(values) + "\n",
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
		},
		// (process.exit ends the program where it is, as Node's does: no catch of the program's takes it)
		"onExit": function(code) {
			throw new Halt(`Process exited with code ${code}`);
		},
		"terminal": terminal === undefined
			? undefined
			: {
					...terminal,
					"raw": function(mode) {
						say({ "raw": mode });
					}
				},
		"install": installer("/workspace", shared, new Disk(disk), new Int32Array(synced), function(wanted) {
			const done = new SharedArrayBuffer(4);

			say({ "fetch": wanted, "done": done });
			sampler?.rest();
			Atomics.wait(new Int32Array(done), 0, 0);
		}),
		"compiled": compiledIn(shared, new Disk(disk)),
		// (a package's fs, child_process and fetch are its own, decided by its baseline, D-36)
		"required": function(id, from, loaded) {
			const given = served(id, loaded);

			return world.ofPackage.module(id, from, given) ?? given;
		},
		"globalsFor": (from) => world.ofPackage.globals(from),
		// A module of the workspace's that runs here and not in tsval, as the Worker's main and what it imports (D-25), counts
		// what it runs as the editor's own do, so the run keeps its lines too (F-42).
		"counting": function(filename) {
			if (!filename.startsWith("/workspace/") || filename.includes("/node_modules/") || !/\.[cm]?[jt]sx?$/u.test(filename)) {
				return undefined;
			}

			const sites = instrument();

			return {
				"before": sites.before,
				"prelude": (version) => preludeOf(filename.slice("/workspace/".length), version, sites.sites())
			};
		},
		// (the program's and its packages' alike, so a package that requires @playwright/test gets the editor's, not npm's)
		"modules": {
			"node:test": "/editor/node-test.ts",
			"@playwright/test": "/editor/playwright-test.ts",
			"playwright/test": "/editor/playwright-test.ts",
			"playwright": "/editor/playwright.ts",
			"playwright-core": "/editor/playwright.ts",
			"esbuild": `${ESBUILD}/index.ts`,
			// (only where the dev server runs a config for what its plugins give: a program that runs Vite gets Vite)
			...environment["EDITOR_VITE"] === undefined
				? {}
				: { "vite": "/editor/vite.ts" },
			"wrangler": "/editor/wrangler.ts",
			"cloudflare:workers": "/editor/wrangler.ts"
		}
	});

	const directory = (): string => packages.getProcess().cwd();

	packages.getProcess().execArgv = execArgv;
	wranglerHost.worker = (main: string) => packages.requireFrom(main, {})(main);

	// A worker_threads Worker is a Web Worker beside this one, over the same files (D-27). (its file by its real path: a
	// package's link in /node_modules is in this worker's memory, which the thread hasn't)
	function threads(filename: string, options: Parameters<Parameters<typeof setThreads>[0]>[1]): ReturnType<Parameters<typeof setThreads>[0]> {
		const { "port1": thread, port2 } = new MessageChannel();
		const begins = {
			...options.eval
				? { "code": filename }
				: {
						"filename": fs.realpathSync(filename)
					},
			"workerData": options.workerData,
			"threadId": options.threadId,
			"cwd": packages.getProcess().cwd(),
			"env": Object.fromEntries(Object.entries(packages.getProcess().env)),
			"buffer": buffer,
			"store": store,
			"disk": disk,
			"tmp": tmp,
			"synced": synced,
			"policy": gate.policy,
			"live": live,
			"program": port2
		};

		say({ "thread": options.threadId, "begins": begins, "calls": callsNow() }, [port2]);

		return {
			"postMessage": function(value, transfer = []) {
				thread.postMessage(value, transfer);
			},
			"listen": function(heard) {
				thread.onmessage = function(event: MessageEvent<Parameters<typeof heard>[0] | Written>) {
					if ("write" in event.data) {
						say(event.data);
					} else {
						try {
							heard(event.data);
						} catch (error) {
							say({ "write": String((error as Error)?.stack ?? error) + "\n", "stream": "err" });
						}
					}
				};
				threadFailed.set(options.threadId, function(message) {
					heard({ "error": new Error(message) });
				});
			},
			"terminate": function() {
				threadFailed.delete(options.threadId);
				thread.close();
				say({ "threadEnded": options.threadId });
			}
		};
	}

	// node, as the program runs it on a file, is a run of its own, which the workbench starts while this one waits, as
	// node-test.test.ts runs node on the tests it wrote. Another command runs as the terminal runs it, in the environment
	// it's started with, while this one waits too (D-46).
	// (a relative cwd from the program's own, as Node takes it: backlog's root is ".")
	const startingOf = ({ command, cwd = ".", env = packages.getProcess().env, ...starting }: ChildStart): ChildStart => ({
		...starting,
		"command": command.split("/").at(-1),
		"cwd": resolved(packages.getProcess().cwd(), cwd).replace(/(?<=.)\/$/u, ""),
		"env": { ...env }
	});

	const spawner = (starting: ChildStart): Spawned => reply(ANSWER_BYTES, function(buffer) {
		say({
			"spawn": startingOf(starting),
			"reply": buffer
		});
	}) as Spawned;

	let children = 0;

	// One the program goes on beside is started by the workbench too, which says what it prints as it prints it. (heard in a
	// job of its own, so what a listener throws ends the program, as any it leaves unhandled)
	function starter(starting: ChildStart, heard: (said: ChildSaid) => void) {
		children += 1;

		const child = children;

		childHeard.set(child, function(said) {
			if ("ended" in said) {
				childHeard.delete(child);
			}

			void Promise.resolve().then(function() {
				heard(said);
				runTicks();
			});
		});
		say({ "child": child, "start": startingOf(starting) });

		return {
			"type": function(typed: string | null) {
				say({ "child": child, "type": typed });
			},
			// (as JSON, as Node's channel sends it)
			"send": function(message: unknown) {
				say({ "child": child, "send": JSON.parse(JSON.stringify(message)) as unknown });
			},
			"disconnect": function() {
				say({ "child": child, "disconnect": true });
			},
			"kill": function() {
				say({ "child": child, "kill": true });
			}
		};
	}

	if (channel === true) {
		channelHeard = channeled(packages.getProcess(), say, { "keep": keep, "letGo": letGo, "ticks": runTicks });
		channelEarly.splice(0).forEach(channelHeard);
	}

	// (a trial starts neither, whatever the policy allows: it has nothing to start them with, so they fail as where nothing
	// can be started)
	onCarrying(standIn);
	setThreads(trial === undefined
		? threads
		: undefined);
	setChildHost(trial === undefined
		? { "spawner": spawner, "starter": starter, "parent": () => packages.getProcess() }
		: undefined);

	// (tsval steps a program synchronously, so the program stops by this worker waiting, on a word the debugger sets to
	// continue it; Stop ends the worker, waiting or not)
	const word = new Int32Array(control);
	const setSince = new Int32Array(breaksSet);
	// (a step, once resumed by one: Step Over ends at a statement no deeper in calls than where it started, Step Into at
	// the next statement, and Step Out at one shallower)
	let stepping: { "how": number; "from": number } | undefined;
	// (the program as it was at each stop, to step back to, or why it couldn't be kept there: D-8)
	const forks: (Fork | string)[] = [];

	function back(): true | string {
		if (forks.length < 2) {
			return "There's no stop before this one to go back to.";
		}

		// (why this stop, or the one before, couldn't be kept)
		return forks.slice(-2).toReversed().find((fork) => typeof fork === "string") ?? true;
	}

	function stepped(calls: Call[]): boolean {
		if (stepping === undefined || stepping.how === STEP_INTO) {
			return stepping !== undefined;
		}

		return stepping.how === STEP_OVER
			? calls.length <= stepping.from
			: calls.length < stepping.from;
	}

	// (the breakpoints, and the last time they were set that's been read; how many times each has been reached; and those
	// whose condition couldn't be evaluated, said once)
	let breaks = { "seen": 0, "breakpoints": breakpoints };
	const reached = new Map<string, number>();
	const failing = new Set<string>();
	// (whether an expression the debugger asked about is running: what it does the policy asks about, it's refused)
	let evaluating = false;

	function evaluate(here: Here, expression: string, call = 0): unknown {
		evaluating = true;

		try {
			return here.evaluate(expression, call);
		} finally {
			evaluating = false;
		}
	}

	function attempt(here: Here, expression: string, failed: (message: string) => unknown): unknown {
		try {
			return evaluate(here, expression);
		} catch (error) {
			return failed(error instanceof Error
				? error.message
				: shown(error));
		}
	}

	// (whether a breakpoint reached stops the program: its condition first, then how many times that held)
	function stops(file: string, { line, condition, hits, log }: Breakpoint, here: Here): boolean {
		const place = `${file}:${line + 1}`;

		if (condition !== undefined && !attempt(here, condition, function(message) {
			if (!failing.has(place + condition)) {
				failing.add(place + condition);
				say({ "log": `The breakpoint at ${place} doesn't stop: its condition, ${condition}, throws ${message}` });
			}

			return false;
		})) {
			return false;
		}

		if (hits !== undefined) {
			reached.set(place, (reached.get(place) ?? 0) + 1);

			if (!hitsMet(hits, reached.get(place))) {
				return false;
			}
		}

		if (log === undefined) {
			return true;
		}

		say({
			"log": log.replaceAll(/\{([^{}]+)\}/gu, function(_match, expression: string) {
				const value = attempt(here, expression, (message) => `{${message}}`);

				return typeof value === "string"
					? value
					: shown(value);
			})
		});

		return false;
	}

	// (why the program stops at a statement, if it does)
	function stopping(file: string, line: number, calls: Call[] | undefined, here: Here): Paused["reason"] | undefined {
		breaks = breaksSince(setSince, breaks.seen) ?? breaks;

		for (const breakpoint of breaks.breakpoints.files[file] ?? []) {
			if (breakpoint.line === line && stops(file, breakpoint, here)) {
				return "breakpoint";
			}
		}

		if (Atomics.load(word, 0) === PAUSE) {
			return "pause";
		}

		return stepped(calls)
			? "step"
			: undefined;
	}

	const answering = (here: Here): Parameters<typeof pause>[1] => ({
		"visible": here.visible,
		"waits": here.waits,
		"evaluate": (expression, call) => evaluate(here, expression, call)
	});
	const values = valuesSaid();
	// (where the program is, as its statement started: where a call it makes stops, D-16)
	let at: { "file": string; "line": number; "here": Here } | undefined;

	function stop(calls: Call[], reason: Paused["reason"], here: Here, thrown?: Thrown): Fork | undefined {
		try {
			forks.push(thrown === undefined
				? here.fork()
				: "Step Back goes to where a statement starts, and this stop is inside one.");
		} catch (error) {
			forks.push((error as Error).message);
		}

		Atomics.store(word, 0, WAITING);
		values.flush();
		say({
			"paused": {
				"calls": calls,
				"reason": reason,
				"back": back(),
				...thrown === undefined
					? {}
					: { "thrown": thrown }
			}
		});

		sampler?.rest();

		const how = pause(word, answering(here), function(answer) {
			say({ "answer": answer });
		});

		// (back to the stop before, where it stops again, as a step lands there)
		if (how === STEP_BACK) {
			forks.pop();
			stepping = { "how": STEP_INTO, "from": 0 };

			return forks.pop() as Fork;
		}

		stepping = how === CONTINUE
			? undefined
			: { "how": how, "from": calls.length };

		return undefined;
	}

	function statement(file: string, line: number, here: Here) {
		at = { "file": file, "line": line, "here": here };

		const calls = stepping === undefined
			? undefined
			: here.calls();
		const reason = stopping(file, line, calls, here);

		return reason === undefined
			? undefined
			: stop(calls ?? here.calls(), reason, here);
	}

	// (a function that's one expression has no statement to stop at, so stepping into its call stops as that starts.
	// Nothing else does: a breakpoint on the line it's in would stop for each of a list's items)
	function entering(_file: string, _line: number, here: Here) {
		return stepping?.how === STEP_INTO
			? stop(here.calls(), "step", here)
			: undefined;
	}

	// (what's thrown stops the program where it is, before anything catches it, if the person asked to stop there)
	function throwing({ error, caught }: { "error": unknown; "caught": boolean }, here: Here): void {
		breaks = breaksSince(setSince, breaks.seen) ?? breaks;

		const { thrown } = breaks.breakpoints;

		if (thrown === undefined || (caught && thrown === "uncaught")) {
			return;
		}

		const calls = here.calls();

		// (outside any statement, as a class's fields can throw, there's nowhere to show)
		if (calls.length > 0) {
			stop(calls, "exception", here, {
				"name": error instanceof Error
					? error.name
					: typeof error,
				"message": error instanceof Error
					? error.message
					: shown(error),
				...error instanceof Error
					? { "stack": error.stack }
					: {},
				"caught": caught
			});
		}
	}

	// (the calls the program is in, or, where a package's timer or promise has none of them under it, as ESLint's jiti writes
	// its cache under npx, where the program last was, so there's a file to open and ask on)
	function callsNow(): Call[] {
		const calls = at?.here.calls() ?? [];

		return calls.length > 0
			? calls
			: [
					{
						"file": at?.file ?? path,
						"line": at?.line ?? 0
					}
				];
	}

	// A call the policy asks about stops the run where it is, and the answer says how it goes: Continue, a step or Stop
	// without one denies it (D-16).
	const gate: Gate = {
		"policy": policy,
		"live": live,
		"trial": trial !== undefined,
		"tmp": "/tmp",
		"bytes": (text) => (packages.requireFrom(cwd + "/[globals]")("buffer") as typeof import("node:buffer")).Buffer.from(text),
		"ask": function(asked) {
			if (at === undefined || evaluating) {
				return { "verdict": "deny", "decided": "policy" };
			}

			const calls = callsNow();

			Atomics.store(word, 0, WAITING);
			values.flush();
			say({
				"paused": {
					"calls": calls,
					"reason": "capability",
					"back": "Step Back goes to where a statement starts, and this stop is inside a call.",
					"ask": { ...asked, "file": at.file, "line": at.line }
				}
			});

			sampler?.rest();

			const how = pause(word, answering(at.here), function(answer) {
				say({ "answer": answer });
			});

			if (how === DECIDE) {
				const answered = decided(word);

				gate.policy = answered.policy ?? gate.policy;
				stepping = undefined;

				return {
					"verdict": answered.verdict,
					"value": answered.value,
					"decided": answered.decided
				};
			}

			stepping = how === CONTINUE || how === STEP_BACK
				? undefined
				: { "how": how, "from": calls.length };

			return { "verdict": "deny", "decided": "refused" };
		}
	};
	const served = servedPages === undefined
		? (_id: string, loaded: unknown) => loaded
		: servingPages(servedPages);
	const world = decidedWorld({
		"gate": gate,
		"hub": linked,
		"tabbed": tabbed,
		"underway": underway,
		"fetch": reach,
		"WebSocket": Sockets,
		"almostnode": { answeringAs, clientWith, loopback, loopbackWebSocket, wasiFiles, wasiOver },
		"baseline": baselineOf("/workspace"),
		"directory": directory,
		"files": (loaded) => callerFs(loaded, "program")
	});

	decideShared(world, packages.getProcess());

	// (what's printed, as Node's console prints it: a string as it is, anything else inspected)
	function printed(values: unknown[]): string {
		const { inspect } = packages.requireFrom(cwd + "/[console]")("util") as typeof import("node:util");

		return values.map((value) => (typeof value === "string"
			? value
			: inspect(value))).join(" ");
	}

	function log(...values: unknown[]) {
		say({
			"log": printed(values)
		});
	}

	// (what the program says to its stderr, as console.error and console.warn do in Node)
	function error(...values: unknown[]) {
		say({
			"write": printed(values) + "\n",
			"stream": "err"
		});
	}

	resize = function(size) {
		resized(packages.getProcess(), size);
	};

	if (sized !== undefined) {
		resize(sized);
	}

	// A program that reads its stdin runs on, as Node's does, until it's ended, the program stops reading it, or exits.
	const { stdin } = packages.getProcess();
	// (whether it has a test, which its run waits for: one that only imports node:test has none)
	let due = false;
	const reading = () => !due && !stdinEnded && exited === undefined && (stdin.listenerCount("readable") > 0 || (stdin.listenerCount("data") > 0 && !stdin.isPaused()));
	const { "promise": broken, "reject": fail } = Promise.withResolvers<never>();
	let stdinEnded = false;
	let exited: number | undefined;
	// (settled as it stops, and a new one as it's waited on, as a program that asks twice reads twice)
	let done = Promise.withResolvers<void>();

	function close() {
		if (!reading()) {
			done.resolve();
		}
	}

	broken.catch(() => undefined);
	// (readline pauses it as it closes, and a program may ask again at once)
	stdin.on("pause", () => {
		setTimeout(close, 0);
	});

	packages.getProcess().once("exit", function(code) {
		exited = Number(code);
		close();
	});

	// (whether something the host does for the program is still to come: a timer its packages set, a server, a fetch)
	const left = () => reading() || timersSet() !== undefined || unserves.size > 0 || underway.ended() !== undefined;

	type = function(typed) {
		try {
			stdin.push(typed);
		} catch (error) {
			// (almostnode's process.exit throws to stop the program, which ends it with its code)
			if (exited === undefined) {
				fail(error);

				return;
			}
		}

		stdinEnded ||= typed === null;
		close();
	};

	for (const typed of typedEarly.splice(0)) {
		type(typed);
	}

	// (almostnode finds what an import names; one that's a file of the workspace's own, as a package of this repository
	// is, linked into node_modules, runs in tsval as the program does, D-7)
	function own(specifier: string, from: string): string | undefined {
		try {
			const file = fs.realpathSync(packages.requireFrom(from).resolve(specifier));

			return file.startsWith("/workspace/") && !file.includes("/node_modules/")
				? file
				: undefined;
		} catch {
			return undefined;
		}
	}

	// A test file's tests run once it has loaded, and node:test says how each came out (`__editorTest`, as the spec runner
	// hears it): the run lasts until they're done, and exits 1 if one failed, as `node --test` does.
	const tests: Tested[] = [];
	const { "promise": tested, "resolve": testsDone } = Promise.withResolvers<number>();
	let testing = false;
	// (the tests running, by their titles: when each began, the lines started since, by file, the pages' realms there were,
	// and what those started since ran, each as it last said)
	const running = new Map<string, { "began": number; "ran": Map<string, Set<number>>; "before": Set<string>; "pages": Map<string, RealmAnswer> }>();

	// (asked as a test is done with a page, before its window closes, which ends its realms)
	async function pagesRan() {
		const tests = [...running.values()];
		const realms = pages.realms().filter((realm) => tests.some((test) => !test.before.has(realm)));

		for (const answer of realms.length > 0 ? await askRealms({ "ask": "ran", "realms": realms }) : []) {
			for (const test of tests.filter((each) => !each.before.has(answer.realm))) {
				test.pages.set(answer.realm, answer);
			}
		}
	}

	Object.assign(globalThis, {
		"__editorTest": function(kind: string, titles?: string, outcome?: Tested["outcome"]) {
			if (kind === "start") {
				running.set(titles, {
					"began": performance.now(),
					"ran": new Map(),
					"before": new Set(pages.realms()),
					"pages": new Map()
				});
			} else if (kind === "end") {
				const { began, ran, "pages": drove } = running.get(titles) ?? {
					"began": performance.now(),
					"ran": new Map<string, Set<number>>(),
					"pages": new Map<string, RealmAnswer>()
				};
				const answers = [...drove.values()];

				running.delete(titles);
				tests.push({
					"titles": JSON.parse(titles) as string[],
					"outcome": outcome,
					"ms": performance.now() - began,
					...isTestFile(path)
						? {
								"ran": Object.fromEntries([...ran].map(([file, lines]) => [
									file,
									[...lines].toSorted((one, other) => one - other)
								]))
							}
						: {},
					...answers.length > 0
						? { "pages": answers }
						: {}
				});
			} else if (kind === "due") {
				due = true;
			} else if (kind === "done") {
				testsDone(Number(titles));
			}
		}
	});

	// (a test file's statements, each counted for the tests running as it starts: a hook on every statement, so a test
	// file's alone)
	function reaching(file: string, line: number, here: Here) {
		for (const each of running.values()) {
			const lines = each.ran.get(file) ?? new Set<number>();

			lines.add(line);
			each.ran.set(file, lines);
		}

		return statement?.(file, line, here);
	}

	// What --import names is found from the working directory: a file of the workspace's runs in tsval before the
	// program, and a package loads in almostnode, as the program's packages do. (packages load first, then files) tsx is
	// how Node runs TypeScript, which tsval runs itself, so importing it has nothing to do here.
	const preloads: string[] = [];
	const here = cwd + "/[import]";
	let failed: unknown;

	for (const specifier of imports.filter((each) => each !== "tsx")) {
		const file = own(specifier, here);

		if (file !== undefined) {
			preloads.push(file);
		} else if (failed === undefined) {
			try {
				packages.requireFrom(here)(specifier);
				await packages.settling(specifier, here);
			} catch (error) {
				failed = error;
			}
		}
	}

	await sampler?.up;

	const result = failed !== undefined
		? {
				"ran": {},
				"covered": {},
				"observed": {},
				"error": failed
			}
		: await run(path, {
				"imports": preloads,
				"skipping": function(switches) {
					skip = switches;
					switches(skipWaits);
				},
				// (and while a timer its packages set is still to fire, as Node's process lasts on one, a timers/promises wait too)
				"lasts": async function() {
					if (due) {
						await tested;
					}

					// (and until what ran then has run all it queued, as Node runs every microtask before it exits: a task comes
					// only once they have, as node:test's summary comes awaits after its last test's timer)
					do {
						if (reading()) {
							done = Promise.withResolvers();
							await Promise.race([done.promise, broken]);
						}

						for (let set = timersSet(); set !== undefined; set = timersSet()) {
							await set;
						}

						if (unserves.size > 0) {
							unserved ??= Promise.withResolvers<void>();
							await unserved.promise;
						}

						await underway.ended();
						await new Promise(function(resolve) {
							setTimeout(resolve, 0);
						});
					} while (left());
				},
				"ending": function() {
					packages.getProcess().emit("beforeExit", exitCodeOf(packages.getProcess()) ?? 0);

					return left();
				},
				// (a data: URL's module has no document for the Margin to show its values on)
				"told": function(told) {
					if (!told.file.startsWith("data:")) {
						values.told(told);
					}
				},
				// (the program's ticks, which its packages share, as Node's process has one queue)
				"ticks": runTicks,
				// (and the stores of its AsyncLocalStorages, which its packages share too)
				"context": stores,
				"starting": starting,
				// (a rejection the program leaves unhandled is its process's to hear, and ends it if nothing there does, as Node's)
				"crashing": function(crash) {
					addEventListener("unhandledrejection", function(rejected) {
						const { reason, promise } = rejected;

						rejected.preventDefault();

						if (!packages.getProcess().emit("unhandledRejection", reason, promise) && !packages.getProcess().emit("uncaughtException", reason, "unhandledRejection")) {
							crash(reason);
						}
					});
				},
				"without": trial?.without,
				"statement": isTestFile(path)
					? reaching
					: statement,
				"entering": entering,
				"throwing": throwing,
				// (the program's process and Buffer are its packages': one cwd, one env, one Buffer, as Node has one; the rest of
				// Node's globals that a worker has too are the host's, crypto among them, its fetch decided as it's called but for
				// one a server of the run's own answers (D-29); its timers are tsval's, which the run lasts on, not those
				// almostnode's Runtime puts on this worker)
				"globals": sharedGlobal({
					...Object.fromEntries(HOST_GLOBALS.filter((name) => name in globalThis).map((name) => [name, globalThis[name as keyof typeof globalThis]])),
					"BroadcastChannel": ProcessChannel,
					"__editorWrangler": wranglerHost,
					// (a package of the workspace's served for a test: test/in-editor/editor.ts)
					"__editorServe": async (folder: string) => serveFolder(linked, folder),
					"fetch": world.program.fetch,
					"WebSocket": world.program.WebSocket,
					"console": {
						"log": log,
						"info": log,
						"debug": log,
						"error": error,
						"warn": error,
						...UNBUILT_CONSOLE
					},
					"process": packages.getProcess(),
					"Buffer": (packages.requireFrom(cwd + "/[globals]")("buffer") as typeof import("node:buffer")).Buffer,
					...timers
				}),
				// (what the program says is something it did, D-12)
				"effects": new Map([
					[log, "console.log"],
					[error, "console.error"]
				]),
				"load": function(specifier, from) {
					if (specifier === "node:test" || specifier === "@playwright/test") {
						testing = true;

						return packages.requireFrom(from)(specifier);
					}

					return world.program.module(specifier, served(specifier, packages.requireFrom(from)(specifier)));
				},
				"settling": (specifier, from) => packages.settling(specifier, from),
				"resolve": own,
				"place": (file) => evaluatedIn(cwd, file),
				"locate": (specifier, from) => packages.requireFrom(from).resolve(specifier)
			});

	const leaving = packages.getProcess();
	const set = exitCodeOf(leaving);
	const asked = exited;

	// (a program that ends by itself, or by what it threw, says so to its listeners of "exit", which may set the code)
	if (asked === undefined) {
		const code = "error" in result || tests.some((test) => test.outcome === "fail")
			? 1
			: set ?? 0;

		try {
			leaving.exit(code);
		} catch (thrown) {
			// (almostnode's process.exit throws to stop the program, which is over)
			if (!(thrown as Error)?.message?.startsWith("Process exited with code")) {
				error(thrown);
				leaving.exitCode = 1;
			}
		}

		if (set === undefined && leaving.exitCode === 0) {
			leaving.exitCode = undefined;
		}
	}

	const counted = evidence?.ran() ?? {};
	const versions = evidence?.versions(counted) ?? {};

	const unread = terminal?.reads === true && !stdin.readableEnded
		? stdin.read() as Uint8Array | string | null
		: null;

	const ended: Ended = {
		...unread === null
			? {}
			: {
					"unread": typeof unread === "string"
						? unread
						: new TextDecoder().decode(unread)
				},
		"ran": result.ran,
		"covered": result.covered,
		"observed": result.observed,
		"took": tookBy(),
		"counted": counted,
		"versions": versions,
		"effects": effectsOf(gate),
		// (what's left of the session's /tmp, as a fraction: the store says itself when it's full)
		"room": (function() {
			const { freeSpace, totalSpace } = (defaultContext.mounts.get("/tmp") as unknown as { "usage": () => { "freeSpace": number; "totalSpace": number } }).usage();

			return freeSpace / totalSpace;
		})(),
		...testing
			? { "tests": tests }
			: {}
	};

	const end = endOf(ended, result, asked === undefined
		? undefined
		: exitCodeOf(leaving) ?? asked, at, exitCodeOf(leaving));

	values.flush();
	// (the workbench unlinks the hub as the run says it ended)
	await ready;
	reporter.flush();
	say(end);
});
