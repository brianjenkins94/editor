import type { AskEvent, ValuesEvent } from "@brianjenkins94/editor-api";
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Terminal } from "almostnode/runtime";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { OwnExtension } from "../workbench/extensions";
import type { RunRegistry } from "../workbench/programs/running";
import type { Run } from "../workbench/runs";
import type { Hosted } from "./host";
import type { ToPage } from "./host/serve";
import type { Answer } from "./paused";
import type { Channeled, Ended, Paused, Started, Typed } from "./worker";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { requestOnce, serve } from "@brianjenkins94/hub";
import { testId } from "@brianjenkins94/util/silo/evidence";
import { syncVersions } from "../npm/versions";
import { blobOid } from "../shared/blob-oid";
import { linesRan, ownEditor, versionsOf, watchPages } from "../shared/coverage";
import { WORKSPACE_CHANGED } from "../shared/workspace-changes";
import { watchPageValues } from "../workbench/dev-server/page-values";
import { readText, startRun } from "../workbench/runs";
import { childrenOf, spawned } from "./children";
import { together } from "./gate";
import { runHost } from "./host";
import { lending } from "./lending";
import { told } from "./paused";
import { policyOf } from "./policy";
import { exitOf, runInSession, sharedBuffer } from "./session";
import { threadsOf } from "./threads";

export { exitOf } from "./session";

type Size = Pick<Terminal, "columns" | "rows">;

// The terminal a run is in: its size, and what's told as it changes, what hears whether the program takes each key, and
// what's handed back what was typed that it never read.
export interface RunTerminal extends Pick<Terminal, "raw" | "reads" | "writes"> { "size": () => Size; "resizing": (resize: ((size: Size) => void) | undefined) => void; "unread": (typed: string) => void }

type RunSaid = Extract<ToPage, { "said": unknown }>["said"];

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
	"terminal"?: RunTerminal;
	"skipping"?: (skip: (skips: boolean) => void) => void;
	"hub": Hub;
	"log": (line: string) => void;
	"write"?: (stream: "out" | "err", data: string) => void;
	"stopped": Promise<void>;
	"breakpoints": Started["breakpoints"];
	// (the debugger's words, and what hands it what tells the run they changed)
	"control": Int32Array;
	"controlling": (tell: () => void) => void;
	// (handed what sets its breakpoints again as it runs)
	"breaking": (set: (breakpoints: Started["breakpoints"]) => void) => void;
	"paused": (at: Paused) => void;
	"answered": (answer: Answer) => void;
	"values": (event: ValuesEvent) => void;
	"listening"?: (port: number) => void;
	// (its channel with the program that forked it: what's sent to it, and where what it sends goes)
	"channel"?: { "sending": (send: (message: Channeled) => void) => void; "heard": (message: Channeled) => void };
	"live"?: boolean;
	// (the id it's listed under, which it's kept under too)
	"id"?: string;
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

// What the worker says, to where it goes: the program's output, the debugger's stops and values, node it runs, and how
// it ended.
function heard(said: RunSaid, running: Running, vscode: typeof vscodeApi, hosted: Hosted, hubHeard: (message: unknown) => void, children: ReturnType<typeof childrenOf>, { own, lent }: ReturnType<typeof lending>, threads: ReturnType<typeof threadsOf>, ended: (ended: Ended) => void): void {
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
	} else if ("raw" in said) {
		own.terminal?.raw(said.raw);
	} else if ("listening" in said) {
		running.listening?.(said.listening);
	} else if ("spawn" in said) {
		const { its, back } = lent();

		void spawned(vscode, running.hub, said.spawn, running.stopped, its).then(function(came) {
			back();
			hosted.say({ "reply": said.reply, "came": came });
		});
	} else if ("child" in said) {
		children.said(said);
	} else if ("channeled" in said || "unchanneled" in said) {
		running.channel?.heard(said);
	} else if ("hub" in said) {
		hubHeard(said.hub);
	} else if ("thread" in said || "threadEnded" in said) {
		threads.said(said);
	} else {
		// (what its threads did, its process did)
		ended({
			...said,
			"effects": together([
				...said.effects,
				...threads.effects()
			])
		});
	}
}

// (the tab's name, once a run has asked for it)
let tab: string | undefined;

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
	// (the pages a server of its own serves, whose modules are given this name to go by: vite-pages.ts)
	const tag = `${ownEditor()}:preview-${crypto.randomUUID().slice(0, 8)}-`;
	const serving = watchPages(tag);
	// (one edited since is told again as the page has the edit)
	const unseen = watchPageValues(tag, root, async function(file) {
		const source = readText(`${root}/${file}`);

		return { "version": await blobOid(source), "source": source };
	}, function(event) {
		running.values?.(event);
	});
	const breaks = new BroadcastChannel(tag);
	let served: Awaited<ReturnType<typeof serving.ran>>;
	// The run answers as its program ends or is stopped, and is kept after, so what's listed as running is: placing the lines of
	// a file it ran parses it with BABLR, which takes minutes for the 70 or so files of the editor's that run a program, until
	// each is parsed once.
	const keep = (its: Parameters<Run["keep"]>[0]): void => {
		run?.keep(its).catch(function(error: unknown) {
			parent.error("the run couldn't be kept", {
				"entry": entry,
				"error": failureText(error)
			});
		});
	};

	try {
		// (the worker reads the pins as the program first requires a package that isn't there, and waits there until
		// they're resolved, so a package.json just written is pinned first)
		const synced = syncVersions(vscode);
		const host = await runHost(buffer, function(changes) {
			running.hub.publish(WORKSPACE_CHANGED, changes);
		});
		const { "promise": ended, resolve, reject } = Promise.withResolvers<Ended | undefined>();
		let hubHeard: ((message: unknown) => void) | undefined;

		void running.stopped.then(() => {
			resolve(undefined);
		});

		const lends = lending(running);
		const { own, lent } = lends;
		const children = childrenOf(vscode, running.hub, lent, function(message) {
			hosted.say(message);
		});

		const threads = threadsOf(running.hub, running.paused, function(message) {
			hosted.say(message);
		});

		if (tab === undefined) {
			void requestOnce(running.hub, "virtual.tab", undefined, { "timeoutMs": Infinity }).then(function(name) {
				tab = name as string;
			}, () => undefined);
		}

		const hosted = host.start({
			"path": uri.path,
			"args": running.args,
			"imports": running.imports,
			"execArgv": running.execArgv,
			"env": running.env,
			"cwd": running.cwd ?? cwd,
			"breakpoints": running.breakpoints,
			"control": told(running.control),
			"policy": policyOf(cwd),
			"live": running.live,
			"pages": root === undefined
				? undefined
				: { "tag": tag, "root": root, "breakpoints": running.breakpoints.files },
			"channel": running.channel !== undefined,
			"terminal": running.terminal === undefined
				? undefined
				: {
						...running.terminal.size(),
						"reads": running.terminal.reads,
						"writes": running.terminal.writes
					},
			"tab": tab
		}, function(message) {
			if ("failed" in message) {
				reject(new Error(message.failed));
			} else {
				heard(message.said, running, vscode, hosted, (said) => { hubHeard?.(said); }, children, lends, threads, resolve);
			}
		});
		const unlink = running.hub.link({
			"send": function(message) {
				hosted.say({ "hub": message });
			},
			"listen": function(hears) {
				hubHeard = hears;

				return function() {
					hubHeard = undefined;
				};
			}
		});

		own.typing?.(function(typed) {
			hosted.say({ "typed": typed });
		});
		own.terminal?.resizing(function(size) {
			hosted.say({ "resized": size });
		});
		running.channel?.sending(function(message) {
			hosted.say(message);
		});
		running.skipping?.(function(skips) {
			hosted.say({ "skipWaits": skips });
		});
		running.controlling(function() {
			hosted.say({
				"control": told(running.control)
			});
		});
		running.breaking(function(breakpoints) {
			hosted.say({ "breakpoints": breakpoints });
			breaks.postMessage(breakpoints.files);
		});
		void synced.finally(function() {
			hosted.say({ "synced": true });
		});

		try {
			result = await ended;
			// (its window closes once this has answered, and its realms with it)
			served = await serving.ran();
		} finally {
			unseen();
			breaks.close();
			serving.stop();
			hosted.stop();
			own.terminal?.resizing(undefined);
			own.terminal?.raw(false);
			children.stop();
			threads.stop();
			unlink();
		}
	} catch (error) {
		keep({ "exit": 1 });

		throw error;
	}

	if (result?.unread !== undefined) {
		running.terminal?.unread(result.unread);
	}

	// What the pages it served ran is a way in of its own, beside what the program did. (a test file's pages are its tests')
	const servedReach = served.answers.length === 0 || result?.tests !== undefined
		? []
		: [
				{ "file": entry, "name": "page|" + entry, "ran": linesRan(served.answers) }
			];

	// (a stopped program is kept as stopped, as a server ends, with nothing of what it ran but its pages: that went with its
	// worker)
	if (result === undefined) {
		keep({
			"exit": exitOf(result),
			"stopped": true,
			...servedReach.length === 0
				? {}
				: {
						"versions": served.versions,
						"reach": {
							"tests": servedReach,
							"replaces": { "names": servedReach.map((each) => each.name) }
						},
						"took": served.took
					}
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

	// What each of a test file's tests ran is its own way in, under its titles, with what the pages it drove ran; the
	// file's run is what ran outside them too. It takes the place of what the file's tests reached before.
	const reached = (result.tests ?? []).filter((test) => test.ran !== undefined).map((test) => ({
		"file": entry,
		"name": test.titles.join(" › "),
		"ran": linesRan(test.pages ?? [], own(test.ran))
	}));
	const pages = (result.tests ?? []).flatMap((test) => test.pages ?? []);

	// A live run skipped its writes (D-17), so its tests' outcomes and what it reached aren't what the code does: it's kept
	// with neither.
	keep({
		"versions": versionsOf(pages, { ...servedReach.length === 0 ? {} : served.versions, ...result.versions }),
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
							...servedReach,
							...reached
						],
						"replaces": {
							"names": [
								"run|" + entry,
								...servedReach.map((each) => each.name)
							],
							...reached.length === 0
								? {}
								: { "file": entry }
						}
					}
				},
		// (a live run skipped its writes, so its times aren't what the program takes)
		...running.live === true
			? {}
			: {
					"took": [
						...result.took.filter((each) => each.file.startsWith(root + "/")).map((each) => ({
							...each,
							"file": each.file.slice(root.length + 1)
						})),
						...servedReach.length === 0
							? []
							: served.took,
						...pages.flatMap((each) => each.took ?? [])
					]
				},
		"observed": own(result.observed)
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
// so the activity line shows it, and its list stops it (F-228). Run File runs the file open in the editor, or one by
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

		const ran = runInSession(vscode, uri.path, {
			"title": "Run File",
			"run": run.id,
			"running": {
				"log": function(line) {
					output.appendLine(line);
					said?.(line);
				},
				// (one that listens is a server, which runs until it's stopped)
				"listening": function(port) {
					run.update({ "kind": "service", "port": port });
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

		const result = await ran;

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
