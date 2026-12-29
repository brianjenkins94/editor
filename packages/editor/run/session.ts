import type * as vscodeApi from "vscode";
import type { ExitedEvent, MessageEvent, RawEvent, TestReport, TestsEvent, UnreadEvent } from "@brianjenkins94/editor-api";
import type { Running } from ".";
import type { Ended } from "./worker";

// What a program is run with. F5's launch configuration says the first three too.
type Given = Pick<Running, "args" | "cwd" | "env" | "imports" | "execArgv">;

// What a run is started with, in its session's configuration, where any debugger reads it: what its program is given; its
// title, as its run is kept, and its `run`, when the starter lists it (the run registry's), the id it's kept under. An
// agent's run isn't the person's to step: their breakpoints don't stop it, and it shows no debug toolbar. `__unasked` asks
// nothing (D-17). `__enter` is the line (from 0) of a program the editor wrote, whose call the person steps into: the
// session stops where that call's own code starts, and never shows the program that made it.
// It has a terminal, of this size to start with, and a channel with the program that forked it, where it says so.
export interface Settings extends Given {
	"__title"?: string;
	"__run"?: string;
	"__agent"?: true;
	"__unasked"?: true;
	"__enter"?: number;
	"__terminal"?: { "columns": number; "rows": number; "reads": boolean; "writes": boolean };
	"__channel"?: true;
}

// What starts a run hears of it, and says to it: what its program prints, a port it listens on, its terminal, what's typed,
// what's sent on its channel, and what stops it.
type Beside = Pick<Running, "terminal" | "typing" | "channel" | "write" | "listening" | "stopped">;

export interface Launched { "title": string; "run"?: string; "running": Given & Beside; "agent"?: true; "live"?: true; "enter"?: number }

// What a run came to: its exit code, as a shell has it, what it threw, and a test file's tests.
export interface Came { "exit": number; "stopped"?: true; "error"?: string; "tests"?: TestReport[] }

const settings = new Map<string, Settings>();
const started = new Map<string, (session: vscodeApi.DebugSession) => vscodeApi.DebugAdapterTracker>();

// (a configuration's settings, once VS Code has put its variables in: one in what a program gives a program it starts is
// the program's own text, and ${command:…} there would run the command. Its variables are paths as the platform writes
// them, backslashes on Windows, and the workspace's have none)
export function withSettings(vscode: typeof vscodeApi, config: vscodeApi.DebugConfiguration): vscodeApi.DebugConfiguration {
	const paths = Object.entries(config).filter(([name, value]) => (name === "program" || name === "cwd") && typeof value === "string").map(([name, value]) => [name, vscode.Uri.file(value as string).path]);

	return { ...config, ...Object.fromEntries(paths), ...settings.get(config["__launch"] as string) };
}

// (each session of a run something here started is heard by it)
export function hearStarted(vscode: typeof vscodeApi): void {
	vscode.debug.registerDebugAdapterTrackerFactory("tsval", {
		"createDebugAdapterTracker": (session) => started.get(session.configuration["__launch"] as string)?.(session)
	});
}

// A session as what started it hears it, in the run contract's events and requests, any debugger's: heard here, in the page,
// as each is sent, so what a program prints is shown in the order it printed it.
function hearing({ debug }: typeof vscodeApi, { write, listening, terminal, typing, channel, stopped }: Beside, came: (came: Came) => void): (session: vscodeApi.DebugSession) => vscodeApi.DebugAdapterTracker {
	return function(session) {
		let tests: TestReport[] | undefined;

		// (it may have ended by then)
		function ask(command: string, args: unknown): void {
			session.customRequest(command, args).then(undefined, () => undefined);
		}

		const events: Record<string, (body: unknown) => void> = {
			"run": function() {
				typing?.(function(typed) {
					ask("stdin", typed === null
						? { "data": "", "end": true }
						: { "data": typed });
				});
				channel?.sending(function(message) {
					ask("message", message);
				});

				if (terminal !== undefined) {
					terminal.resizing(function(size) {
						ask("resize", size);
					});
					// (it may have changed as the session started)
					ask("resize", terminal.size());
				}

				void stopped.then(() => debug.stopDebugging(session));
			},
			"output": function(body) {
				const { category, output } = body as { "category": string; "output": string };

				write?.(category === "stderr"
					? "err"
					: "out", output);
			},
			"listening": (body) => listening?.((body as { "port": number }).port),
			"raw": (body) => terminal?.raw((body as RawEvent).raw),
			"unread": (body) => terminal?.unread((body as UnreadEvent).data),
			"message": (body) => channel?.heard(body as MessageEvent),
			"tests": function(body) {
				({ tests } = body as TestsEvent);
			},
			"exited": function(body) {
				const { exitCode, ...how } = body as ExitedEvent;

				terminal?.resizing(undefined);
				came({ "exit": exitCode, ...how, "tests": tests });
			}
		};

		return {
			"onDidSendMessage": function({ type, event, body }: { "type": string; "event"?: string; "body"?: unknown }) {
				if (type === "event") {
					events[event]?.(body);
				}
			},
			// (the debugger let go of it, so it's said all it will)
			"onWillStopSession": () => { came({ "exit": exitOf(undefined), "stopped": true }); }
		};
	};
}

// The workspace's buffer, which a run's worker reads the workspace through: a page that isn't cross-origin isolated
// can't share one, and runs nothing.
export function sharedBuffer(buffer: SharedArrayBuffer | undefined): SharedArrayBuffer {
	if (buffer === undefined) {
		throw new Error("A program runs in a worker, which reads the workspace the editor shares with it, and this page can't share it: it isn't cross-origin isolated.");
	}

	return buffer;
}

// A run as a debug session of the editor's debugger, as Run File and the terminal start one (D-15): it comes to what the
// run came to. Its output stays where the starter sends it, so the session doesn't open the
// Debug Console, and the terminal's doesn't open the Run and Debug view either.
export async function runInSession(vscode: typeof vscodeApi, file: string, launched: Launched, options: { "noDebug"?: boolean; "quiet"?: boolean } = {}): Promise<Came> {
	const id = crypto.randomUUID();
	const came = Promise.withResolvers<Came>();
	const { "running": { args, cwd, env, imports, execArgv, ...beside }, title, run, agent, live, enter } = launched;
	const { terminal, channel } = beside;

	started.set(id, hearing(vscode, beside, came.resolve));
	settings.set(id, {
		"args": args,
		"cwd": cwd,
		"env": env,
		"imports": imports,
		"execArgv": execArgv,
		"__title": title,
		"__run": run,
		"__agent": agent,
		"__unasked": live,
		"__enter": enter,
		"__terminal": terminal && { ...terminal.size(), "reads": terminal.reads, "writes": terminal.writes },
		"__channel": channel === undefined
			? undefined
			: true
	});

	try {
		if (!await vscode.debug.startDebugging(undefined, {
			"type": "tsval",
			"request": "launch",
			"name": `${launched.title} ${vscode.workspace.asRelativePath(file, false)}`,
			"program": file,
			"internalConsoleOptions": "neverOpen",
			"__launch": id
		}, {
			"noDebug": options["noDebug"] === true,
			"suppressDebugView": options["quiet"] === true || launched.agent === true,
			"suppressDebugToolbar": launched.agent === true
		})) {
			throw new Error("The run's debug session didn't start.");
		}

		return await came.promise;
	} finally {
		settings.delete(id);
		started.delete(id);
	}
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
