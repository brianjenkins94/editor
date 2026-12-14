import type { AskEvent, ValuesEvent } from "@brianjenkins94/editor-api";
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Spawned } from "almostnode/runtime";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { OwnExtension } from "../workbench/extensions";
import type { RunRegistry } from "../workbench/running";
import type { Answer } from "./paused";
import type { Ended, Paused, Said, Skipping, Spawning, Started, Typed } from "./worker";
import { failureText, watchWorker } from "@brianjenkins94/editor-api/failures";
import { portTransport, serve } from "@brianjenkins94/hub";
import * as fs from "@brianjenkins94/util/fs";
import { testId } from "@brianjenkins94/util/silo/evidence";
import { policyOf } from "../capabilities/policy";
import { linesRan } from "../shared/coverage";
import { readText, startRun } from "../workbench/runs";
import { EVAL_DIR, evaluated } from "../workbench/terminal/commands/node/node";
import { syncVersions } from "../workbench/versions";
import { runInSession, sharedBuffer } from "./session";
import { fetchFor, renewIfFull, sharedStores } from "./stores";

// What a run does with the program's log, and what stops it: Run File's notification's Cancel, or the debugger's stop.
// A terminal's run also has the program's arguments and imports, the directory it's run in (else the workspace's), and
// is handed what types to its stdin, and the hub its @playwright/test pages are driven over. The debugger's
// run is handed what switches Skip Waits, and also has breakpoints, the word that continues it or asks what it sees, what to do when it stops at one, and what to
// do with an answer, and where each value the program makes goes (D-14). A live run asks nothing (D-17).
export interface Running {
	"args"?: string[];
	"cwd"?: string;
	"imports"?: string[];
	"execArgv"?: string[];
	"env"?: Record<string, string>;
	"typing"?: (type: (typed: Typed["typed"]) => void) => void;
	"skipping"?: (skip: (skips: boolean) => void) => void;
	"hub": Hub;
	"log": (line: string) => void;
	"write"?: (stream: "out" | "err", data: string) => void;
	"stopped": Promise<void>;
	"breakpoints": Started["breakpoints"];
	"control": SharedArrayBuffer;
	"paused": (at: Paused) => void;
	"answered": (answer: Answer) => void;
	"values": (event: ValuesEvent) => void;
	"listening"?: (port: number) => void;
	"live"?: boolean;
	// (the id it's listed under, which it's kept under too)
	"id"?: string;
}

// A run's exit, as a shell has it: 130 for a program stopped, 1 for one that threw, and a program's own for one that
// called process.exit.
export function exitOf(result: Ended | undefined): number {
	if (result === undefined) {
		return 130;
	}

	if (result.exit !== undefined) {
		return result.exit;
	}

	return "error" in result
		? 1
		: 0;
}

// A file an agent names, relative to the workspace or absolute under it, that's there.
export async function workspaceFile(vscode: typeof vscodeApi, path: string): Promise<vscodeApi.Uri> {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace";
	const absolute = path.startsWith("/")
		? path
		: `${root}/${path}`;

	if (!absolute.startsWith(`${root}/`)) {
		throw new Error(`${path} is outside the workspace.`);
	}

	const uri = vscode.Uri.file(absolute);

	await Promise.resolve(vscode.workspace.fs.stat(uri)).catch(function() {
		throw new Error(`There's no file ${path}.`);
	});

	return uri;
}

// (the hub, as a port a worker links its own to)
function portTo(hub: Hub): { "port": MessagePort; "unlink": () => void } {
	const channel = new MessageChannel();

	return {
		"port": channel.port2,
		"unlink": hub.link(portTransport(channel.port1))
	};
}

// (node that couldn't be run, and why)
function unspawned(error: string): Spawned {
	return {
		"status": null,
		"stdout": "",
		"stderr": "",
		"error": error
	};
}

// Node's flags before the file that take a value, as `--import x` or `--import=x`.
const VALUED = new Set(["--import", "--test-reporter", "--test-reporter-destination"]);

// Node's flags a run does already: a test file's ends when its tests do.
const ACCEPTED = new Set(["--test-force-exit"]);

// Node's flags that give code to run in place of a file, or say it's an ES module.
const EVALUATING = new Set([
	"-e",
	"--eval",
	"-p",
	"--print",
	"--input-type"
]);

interface Flags {
	"imports": string[];
	"execArgv": string[];
	"test": boolean;
	"code"?: string;
	"print": boolean;
	"module": boolean;
}

// What node's flags before its file say: what it imports (--import), whether it runs test files (--test), what the
// run's node:test reads (--test-reporter and its destination), and code it runs in place of a file (-e, -p and
// --input-type); then the rest. Another flag isn't yet.
function flagsOf(args: string[]): Flags & { "rest": string[] } | undefined {
	const flags: Flags = {
		"imports": [],
		"execArgv": [],
		"test": false,
		"print": false,
		"module": false
	};
	let at = 0;

	for (; at < args.length && args[at].startsWith("-"); at += 1) {
		const equals = args[at].indexOf("=");
		const flag = equals === -1
			? args[at]
			: args[at].slice(0, equals);

		if (flag === "--test" && equals === -1) {
			flags.test = true;
		} else if (EVALUATING.has(flag) && (equals !== -1 || at + 1 < args.length)) {
			const value = equals === -1
				? args[at += 1]
				: args[at].slice(equals + 1);

			if (flag === "--input-type") {
				flags.module = value === "module";
			} else {
				flags.code = value;
				flags.print = flag === "-p" || flag === "--print";
			}
		} else if (VALUED.has(flag) && (equals !== -1 || at + 1 < args.length)) {
			const value = equals === -1
				? args[at += 1]
				: args[at].slice(equals + 1);

			if (flag === "--import") {
				flags.imports.push(value);
			} else {
				flags.execArgv.push(`${flag}=${value}`);
			}
		} else if (!ACCEPTED.has(args[at])) {
			return undefined;
		}
	}

	return {
		...flags,
		"rest": args.slice(at)
	};
}

// node, as a program runs it: a run of its own, in a debug session as the terminal's node is (D-13), stopped with the
// program that ran it, and what it came to, its output kept to answer with. With --test, each file named is a run, one
// after another, as the terminal's `node --test` runs them, and it exits 1 if one did; finding them, from a glob or
// none named, isn't yet. Code given with -e or -p runs as a file, as the terminal's node -e runs it, and what follows is
// its arguments. Another command runs as the terminal runs it (D-46).
async function spawned({ "spawn": { command, args, cwd, env = {}, input } }: Spawning, vscode: typeof vscodeApi, hub: Hub, stopped: Promise<void>): Promise<Spawned> {
	if (command !== "node") {
		// (the terminal's module, loaded as a program first starts a command: it's Vite's, which this module's tests aren't)
		const { runCommand } = await import("../workbench/terminal");

		return runCommand(vscode, hub, command, args, { "cwd": cwd, "env": env, "input": input });
	}

	const flags = flagsOf(args);

	if (flags === undefined || (flags.rest.length === 0 && flags.code === undefined) || (flags.test && flags.rest.some((file) => /[*?]/u.test(file)))) {
		return unspawned("Not yet implemented.");
	}

	const scratch = flags.code === undefined
		? undefined
		: evaluated(flags.code, flags.print, flags.module);
	// (each file run, and the program's arguments: none for tests)
	let files = flags.test
		? flags.rest
		: flags.rest.slice(0, 1);
	let given = flags.test
		? []
		: flags.rest.slice(1);

	if (scratch !== undefined) {
		files = [scratch.path];
		given = flags.rest;
	}

	const printed = { "out": "", "err": "" };
	let status = 0;

	try {
		if (scratch !== undefined) {
			await fs.mkdir(EVAL_DIR, { "recursive": true });
			await fs.writeFile(scratch.path, scratch.text);
		}

		for (const file of files) {
			const result = await runInSession(vscode, new URL(file, `file://${cwd}/`).pathname, {
				"title": "node",
				"running": {
					"args": given,
					"imports": flags.imports,
					"execArgv": flags.execArgv,
					// (what it was given, as Node's child_process passes it: a variable set to undefined is left out)
					"env": Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
					"cwd": cwd,
					"log": function(line) {
						printed.out += line + "\n";
					},
					"write": function(stream, data) {
						printed[stream] += data;
					},
					"stopped": stopped
				}
			}, {
				"noDebug": true,
				"quiet": true
			});

			if (result !== undefined && "error" in result) {
				printed.err += result.error + "\n";
			}

			status ||= exitOf(result);
		}

		return {
			"status": status,
			"stdout": printed.out,
			"stderr": printed.err
		};
	} catch (error) {
		return unspawned(failureText(error));
	} finally {
		if (scratch !== undefined) {
			await fs.rm(scratch.path, { "force": true }).catch(() => undefined);
		}
	}
}

// (the answer, where the worker that's waiting on it reads it)
function answer(buffer: SharedArrayBuffer, said: Spawned): void {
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

// What the worker says, to where it goes: the program's output, the debugger's stops and values, node it runs, and how
// it ended.
function heard(said: Said, running: Running, vscode: typeof vscodeApi, ended: (ended: Ended) => void): void {
	if ("log" in said) {
		running.log(said.log);
	} else if ("write" in said) {
		if (running.write === undefined) {
			running.log(said.write.replace(/\n$/u, ""));
		} else {
			running.write(said.stream, said.write);
		}
	} else if ("paused" in said) {
		running.paused?.(said.paused);
	} else if ("answer" in said) {
		running.answered?.(said.answer);
	} else if ("values" in said) {
		running.values?.(said.values);
	} else if ("listening" in said) {
		running.listening?.(said.listening);
	} else if ("spawn" in said) {
		void spawned(said, vscode, running.hub, running.stopped).then(function(came) {
			answer(said.reply, came);
		});
	} else if ("fetch" in said) {
		fetchFor(said);
	} else {
		ended(said);
	}
}

// The file runs in a worker of its own, which ends when the program does or as it's stopped (D-3). One in the workspace
// is kept as a run (F-40): what it ran, or that it was stopped. What it comes to, undefined if it was stopped.
export async function runInWorker(vscode: typeof vscodeApi, uri: vscodeApi.Uri, buffer: SharedArrayBuffer, title: string, running: Running, bablr: Bablr, parent: Logger): Promise<Ended | undefined> {
	using span = parent.span("editor.run.worker", { "path": uri.path });
	// A file outside the workspace is run but not kept: a run's entry is a file in the repository.
	const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.path;
	const cwd = root ?? "/";
	const entry = uri.path.slice(cwd.length + 1);
	const run = root === undefined
		? undefined
		: startRun(root, { "title": `${title} ${entry}`, "entry": entry, "runtime": "tsval" }, bablr, span, running.id);
	let result: Ended | undefined;
	const started = performance.now();

	try {
		// (the worker reads the pins as the program first requires a package that isn't there, and waits there until
		// they're resolved, so a package.json just written is pinned first)
		const synced = new SharedArrayBuffer(4);
		const mine = sharedStores();

		void syncVersions(vscode).finally(function() {
			Atomics.store(new Int32Array(synced), 0, 1);
			Atomics.notify(new Int32Array(synced), 0);
		});

		const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module" });
		const { port, unlink } = portTo(running.hub);

		running.typing?.(function(typed) {
			worker.postMessage({ "typed": typed } satisfies Typed);
		});
		running.skipping?.(function(skips) {
			worker.postMessage({ "skipWaits": skips } satisfies Skipping);
		});
		const { "promise": ended, resolve, reject } = Promise.withResolvers<Ended | undefined>();

		worker.addEventListener("message", function(event: MessageEvent) {
			heard(event.data as Said, running, vscode, resolve);
		});
		// (a module that couldn't load says so, where its error event's message is empty)
		watchWorker(worker, "run-worker", function(message) {
			reject(new Error(message));
		});
		void running.stopped.then(() => {
			resolve(undefined);
		});
		worker.postMessage({
			"path": uri.path,
			"args": running.args,
			"imports": running.imports,
			"execArgv": running.execArgv,
			"env": running.env,
			"cwd": running.cwd ?? cwd,
			"buffer": buffer,
			"breakpoints": running.breakpoints,
			"control": running.control,
			"hub": port,
			"policy": policyOf(cwd),
			"live": running.live,
			"synced": synced,
			"store": mine.store,
			"disk": mine.disk,
			"tmp": mine.tmp
		} satisfies Started, [port]);

		try {
			result = await ended;
		} finally {
			worker.terminate();
			unlink();
		}

		renewIfFull(mine, result);
	} catch (error) {
		await run?.keep({ "exit": 1 });

		throw error;
	}

	// (a stopped program is kept as stopped, with nothing of what it ran: that went with its worker)
	if (result === undefined) {
		await run?.keep({
			"exit": exitOf(result),
			"stopped": true
		});
		span.end({ "stopped": true });

		return undefined;
	}

	if ("error" in result) {
		span.error("the program threw", { "error": result.error });
	}

	if (run === undefined) {
		return result;
	}

	// (the program's files, by their paths in the workspace)
	const own = <Of>(byFile: Record<string, Of>) => Object.fromEntries(Object.entries(byFile).filter(([file]) => file.startsWith(root + "/")).map(([file, of]) => [
		file.slice(root.length + 1),
		of
	]));
	// (the program's lines; and the editor's own that ran it, tsval's and almostnode's, each file a way in of its own under
	// the run's name, so its lines are its owner's, not the program's feature's)
	const ran = linesRan([], own(result.ran));
	const counted = linesRan([
		{ "realm": "run", "ran": result.counted }
	]);
	const ranIt = Object.entries(counted).map(([file, lines]) => ({
		"file": file,
		"name": "run|" + entry,
		"ran": { [file]: lines }
	}));

	// A module's inline tests, under isEntry, ran as it did: their outcome is kept under <file>#, as silo test --inline
	// keeps it, so a pass in the editor vouches for the files it ran, by their blob oids (D-6).
	const inline = readText(uri.path).includes("isEntry(import.meta)");

	// A test file's tests are each kept under <file>#<titles>, as silo test keeps them.
	const tests = result.tests?.map((test) => ({
		"id": testId(entry, test.titles),
		"outcome": test.outcome,
		"ms": test.ms
	})) ?? (inline
		? [
				{
					"id": testId(entry, []),
					"outcome": exitOf(result) === 0
						? "pass" as const
						: "fail" as const,
					"ms": performance.now() - started
				}
			]
		: undefined);

	// What each of a test file's tests ran is its own way in, under its titles, as the spec runner keeps a spec's tests'; the
	// file's run is what ran outside them too. It takes the place of what the file's tests reached before.
	const reached = (result.tests ?? []).filter((test) => test.ran !== undefined).map((test) => ({
		"file": entry,
		"name": test.titles.join(" › "),
		"ran": own(test.ran)
	}));

	// The run answers as its program ends, and what it ran is kept after: placing a file's lines parses it with BABLR, which
	// takes minutes for the 70 or so files of the editor's that run a program, until each is parsed once. A live run skipped
	// its writes (D-17), so its tests' outcomes and what it reached aren't what the code does: it's kept with neither.
	void run.keep({
		"versions": result.versions,
		"exit": exitOf(result),
		"effects": result.effects,
		...tests === undefined || running.live === true
			? {}
			: { "tests": tests },
		...running.live === true
			? {}
			: {
					"reach": {
						"tests": [
							{ "file": entry, "name": "run|" + entry, "ran": ran },
							...ranIt,
							...reached
						],
						"replaced": (test) => test.name === "run|" + entry || (reached.length > 0 && test.file === entry)
					}
				},
		"observed": own(result.observed)
	}).catch(function(error: unknown) {
		parent.error("the run couldn't be kept", {
			"entry": entry,
			"error": failureText(error)
		});
	});
	span.end({ "entry": entry, "files": Object.keys(ran).length });

	return result;
}

// What a run that's asked for printed, as much as is said back: its last lines, each cut short past a length.
const SAID_LINES = 500;
const SAID_LINE_CHARS = 2000;
const WAIT_MS = 60_000;
const MOST_WAIT_MS = 300_000;

// (the last lines a run printed, each cut short past a length)
function lastLines(lines: string[]): { "output": string[]; "outputLeftOut"?: number } {
	return {
		"output": lines.slice(-SAID_LINES).map((line) => (line.length > SAID_LINE_CHARS
			? `${line.slice(0, SAID_LINE_CHARS)}… (${String(line.length)} characters)`
			: line)),
		...lines.length > SAID_LINES
			? { "outputLeftOut": lines.length - SAID_LINES }
			: {}
	};
}

export const runFileExtension: OwnExtension = {
	"name": "run-file",
	"contributes": {
		"commands": [
			{
				"command": "editor.run.file",
				"title": "Run File",
				"category": "Editor"
			}
		]
	}
};

// A run is a debug session (D-15), its output in Run File's channel. It's listed with what else is running while it runs,
// so the status bar's list shows it, and stops it as Cancel does. Run File runs the file open in the editor, or one by
// its path; `run.file` asks the same run of a file in the workspace, for an agent's script_run, and says what it printed
// and how it ended, or that it's stopped at a call, asking in the Margin (F-66).
export function installRunFile(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, runs: RunRegistry, hub: Hub, parent: Logger): void {
	const output = vscode.window.createOutputChannel("Run File");

	// (an agent's, when what it says is to be said back)
	async function runFile(uri: vscodeApi.Uri, said?: (line: string) => void): Promise<Ended | undefined> {
		sharedBuffer(buffer);
		// (tsval reads the file and what it imports from the disk, so what's run is what's saved)
		const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());

		if (open?.isDirty === true) {
			await open.save();
		}

		output.clear();
		output.show(true);

		const title = `Run File ${vscode.workspace.asRelativePath(uri)}`;
		const result = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": title, "cancellable": true }, async function(_progress, cancelled) {
			const { "promise": stopped, resolve } = Promise.withResolvers<void>();
			const run = runs.start({
				"title": title,
				"kind": "task",
				"cwd": vscode.workspace.getWorkspaceFolder(uri)?.uri.path ?? "/",
				"origin": { "other": "Run File" },
				"entry": uri.path,
				"runtime": "tsval"
			}, () => {
				resolve();
			});

			cancelled.onCancellationRequested(() => {
				resolve();
			});

			const ran = runInSession(vscode, uri.path, {
				"title": "Run File",
				"run": run.id,
				"running": {
					"log": function(line) {
						output.appendLine(line);
						said?.(line);
					},
					"write": function(_stream, data) {
						output.append(data);
						said?.(data.replace(/\n$/u, ""));
					},
					"stopped": stopped
				},
				...said === undefined
					? {}
					: { "agent": true }
			});

			ran.then(function(ended) {
				run.end(exitOf(ended), ended === undefined);
			}, function() {
				run.end(1);
			});

			return ran;
		});

		if (result === undefined) {
			output.appendLine("Stopped.");
		} else if ("error" in result) {
			output.appendLine(result.error);
			said?.(result.error);
		}

		return result;
	}

	vscode.commands.registerCommand("editor.run.file", async function(file?: vscodeApi.Uri | string) {
		using span = parent.span("editor.run.file");
		const document = vscode.window.activeTextEditor?.document;
		const uri = typeof file === "string"
			? vscode.Uri.file(file)
			: file ?? document?.uri;

		if (uri === undefined) {
			void vscode.window.showErrorMessage("Run File runs the file open in the editor, and none is.");

			return;
		}

		if (file === undefined && document?.isUntitled === true) {
			void vscode.window.showErrorMessage("Run File runs a file from the disk, and this one hasn't been saved.");

			return;
		}

		await runFile(uri).catch(function(error: unknown) {
			span.error("the file couldn't be run", {
				"error": failureText(error)
			});
			void vscode.window.showErrorMessage(failureText(error));
		});
	});

	// (a run's worker asks as it ends, to know what it sent before has been heard)
	serve(hub, "run.ending", () => undefined);

	serve(hub, "run.file", async function(args) {
		const { path, timeoutMs } = (args ?? {}) as { "path"?: unknown; "timeoutMs"?: unknown };

		if (typeof path !== "string" || path === "") {
			throw new TypeError("run.file takes { path, timeoutMs? }: a file in the workspace, relative to it or absolute under it.");
		}

		const uri = await workspaceFile(vscode, path);

		const lines: string[] = [];
		const asked = Promise.withResolvers<{ "asking": AskEvent; "session": string }>();
		const listening = vscode.debug.onDidReceiveDebugSessionCustomEvent(function({ session, event, body }) {
			if (event === "ask" && session.configuration["program"] === uri.path) {
				asked.resolve({ "asking": body as AskEvent, "session": session.id });
			}
		});
		const wait = typeof timeoutMs === "number" && timeoutMs > 0
			? Math.min(timeoutMs, MOST_WAIT_MS)
			: WAIT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;

		try {
			const answer = await Promise.race([
				runFile(uri, function(line) {
					lines.push(line);
				}).then((ended) => ({ "ended": ended })),
				asked.promise,
				new Promise<{ "running": true }>(function(resolve) {
					timer = setTimeout(function() {
						resolve({ "running": true });
					}, wait);
				})
			]);

			if ("asking" in answer) {
				const { capability, callee, resource, line } = answer.asking;

				return {
					...lastLines(lines),
					"asking": {
						"capability": capability,
						"callee": callee,
						"resource": resource,
						"line": line + 1,
						"session": answer.session,
						"answer": "in the Margin, on its line"
					}
				};
			}

			if ("running" in answer) {
				return {
					...lastLines(lines),
					"running": `still running after ${String(wait)} ms: runs_list lists it, and runs_stop stops it`
				};
			}

			return {
				...lastLines(lines),
				...answer.ended === undefined
					? { "stopped": true }
					: {
							"exit": exitOf(answer.ended)
						},
				...answer.ended !== undefined && "error" in answer.ended
					? { "error": answer.ended.error }
					: {},
				// (a test file's tests, each as its run is kept: `<file>#<titles>`, F-70)
				...answer.ended?.tests === undefined
					? {}
					: {
							"tests": answer.ended.tests.map((test) => ({
								"id": testId(vscode.workspace.asRelativePath(uri, false), test.titles),
								"outcome": test.outcome,
								"ms": Math.round(test.ms)
							}))
						}
			};
		} finally {
			clearTimeout(timer);
			listening.dispose();
		}
	});
}
