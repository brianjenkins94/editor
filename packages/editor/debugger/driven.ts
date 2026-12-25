import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import { serve } from "@brianjenkins94/hub";
import { workspaceFile } from "../run";

// A debug session as an agent's tools see it (F-47): where it is, as the Call Stack shows it, and what it sees there, as
// Variables shows its Local scope, with what it has logged. Lines count from 1, as the editor shows them.
export interface Outcome {
	"session": string;
	"program": string;
	"state": "running" | "stopped" | "terminated";
	"reason"?: string;
	// (what the program threw there: its name and message)
	"thrown"?: string;
	"line"?: number;
	"code"?: string;
	"locals"?: { "name": string; "value": string }[];
	"output": string[];
}

// A breakpoint with a condition, a hit count or a message to log, as the gutter's Edit Breakpoint gives one.
interface Asked { "line": number; "condition"?: string; "hitCount"?: string; "logMessage"?: string }

// The toolbar's buttons, as the debug protocol names them.
const ACTIONS = new Set([
	"continue",
	"next",
	"stepIn",
	"stepOut",
	"stepBack"
]);

// (a program is one thread)
const THREAD = 1;

// What a session has said: its state, why it last stopped, what it logged, and who waits for it to stop or end.
interface Heard { "session": vscodeApi.DebugSession; "state": Outcome["state"]; "reason"?: string; "thrown"?: string; "output": string[]; "settled": PromiseWithResolvers<void> }

function heard(each: Heard, message: { "type"?: string; "event"?: string; "body"?: Record<string, unknown> }): void {
	if (message.type !== "event") {
		return;
	}

	if (message.event === "output") {
		each.output.push(...(message.body["output"] as string).replace(/\n$/u, "").split("\n"));
	} else if (message.event === "stopped" || message.event === "terminated") {
		each.state = message.event === "stopped"
			? "stopped"
			: "terminated";
		each.reason = message.body?.["reason"] as string | undefined;
		each.thrown = message.body?.["text"] as string | undefined;
		each.settled.resolve();
	} else if (message.event === "continued") {
		each.state = "running";
	}
}

// Where it is now: a stopped one's statement, the code on its line and what it sees there.
async function outcomeOf(vscode: typeof vscodeApi, each: Heard): Promise<Outcome> {
	const { session, state, reason, output } = each;
	const outcome: Outcome = {
		"session": session.id,
		"program": vscode.workspace.asRelativePath(session.configuration["program"] as string),
		"state": state,
		"output": output
	};

	if (state !== "stopped") {
		return outcome;
	}

	const { "stackFrames": [frame] } = await session.customRequest("stackTrace", { "threadId": THREAD }) as { "stackFrames": { "id": number; "line": number; "source": { "path": string } }[] };
	const { "scopes": [local] } = await session.customRequest("scopes", { "frameId": frame.id }) as { "scopes": { "variablesReference": number }[] };
	// (a thread that asks has none to show)
	const { variables } = local === undefined
		? { "variables": [] }
		: await session.customRequest("variables", { "variablesReference": local.variablesReference }) as { "variables": { "name": string; "value": string }[] };
	const document = await vscode.workspace.openTextDocument(vscode.Uri.file(frame.source.path));

	return {
		...outcome,
		"reason": reason,
		"thrown": each.thrown,
		"line": frame.line,
		"code": document.lineAt(frame.line - 1).text,
		"locals": variables.map(({ name, value }) => ({ "name": name, "value": value }))
	};
}

// An agent drives the debugger as a person does (README, Agent tools): F5's session, the gutter's breakpoints and the
// toolbar's steps, each a hub request its tools ask.
export function serveDriven(vscode: typeof vscodeApi, hub: Hub): void {
	const going = new Map<string, Heard>();

	function sessionOf(args: unknown): Heard {
		const { session } = (args ?? {}) as { "session"?: string };

		if (session !== undefined) {
			const each = going.get(session);

			if (each === undefined) {
				throw new Error(`There's no debug session ${session}.`);
			}

			return each;
		}

		if (going.size !== 1) {
			throw new Error(going.size === 0
				? "There's no debug session: start one with debug_start."
				: "There are several debug sessions, so say which.");
		}

		return going.values().next().value;
	}

	// (until it stops or ends, from what's asked of it now)
	async function settles(each: Heard, ask: () => Thenable<unknown>): Promise<Outcome> {
		each.settled = Promise.withResolvers();
		await ask();
		await each.settled.promise;

		if (each.state === "terminated") {
			going.delete(each.session.id);
		}

		return outcomeOf(vscode, each);
	}

	async function setBreakpoints(program: string, lines: (number | Asked)[]): Promise<void> {
		const uri = await workspaceFile(vscode, program);

		vscode.debug.removeBreakpoints(vscode.debug.breakpoints.filter((each) => each instanceof vscode.SourceBreakpoint && each.location.uri.toString() === uri.toString()));
		vscode.debug.addBreakpoints(lines.map(function(each) {
			const { line, condition, hitCount, logMessage }: Asked = typeof each === "number"
				? { "line": each }
				: each;

			return new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line - 1, 0)), true, condition, hitCount, logMessage);
		}));
	}

	const starting = new Map<string, (each: Heard) => void>();

	vscode.debug.registerDebugAdapterTrackerFactory("tsval", {
		"createDebugAdapterTracker": function(session) {
			const each: Heard = {
				"session": session,
				"state": "running",
				"output": [],
				"settled": Promise.withResolvers()
			};

			going.set(session.id, each);
			starting.get(session.configuration["__driven"] as string)?.(each);

			return {
				"onDidSendMessage": function(message: Parameters<typeof heard>[1]) {
					heard(each, message);
				}
			};
		}
	});
	vscode.debug.onDidTerminateDebugSession(function(session) {
		going.delete(session.id);
	});

	serve(hub, "debug.breakpoints", async function(args) {
		const { program, lines } = args as { "program": string; "lines": (number | Asked)[] };

		await setBreakpoints(program, lines);
	});

	serve(hub, "debug.start", async function(args) {
		const { program, breakpoints, exceptions } = args as { "program": string; "breakpoints"?: (number | Asked)[]; "exceptions"?: "all" | "uncaught" };
		const uri = await workspaceFile(vscode, program);

		if (breakpoints !== undefined) {
			await setBreakpoints(program, breakpoints);
		}

		const driven = crypto.randomUUID();
		const started = Promise.withResolvers<Heard>();

		starting.set(driven, started.resolve);

		try {
			if (!await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], {
				"type": "tsval",
				"request": "launch",
				"name": `Run ${vscode.workspace.asRelativePath(uri)}`,
				"program": uri.path,
				"exceptions": exceptions,
				"__driven": driven
			})) {
				throw new Error(`The debugger couldn't start ${program}.`);
			}

			const each = await started.promise;

			await each.settled.promise;

			return await outcomeOf(vscode, each);
		} finally {
			starting.delete(driven);
		}
	});

	serve(hub, "debug.sessions", function() {
		return Promise.all(Array.from(going.values(), (each) => outcomeOf(vscode, each)));
	});

	serve(hub, "debug.state", (args) => outcomeOf(vscode, sessionOf(args)));

	// (as the Debug Console does, in the call the program stopped in, with what's in what it comes to)
	serve(hub, "debug.evaluate", async function(args) {
		const { expression } = args as { "expression": string };
		const { session, state } = sessionOf(args);

		if (state !== "stopped") {
			throw new Error("The program isn't stopped, so there's nothing to evaluate it in.");
		}

		const { "stackFrames": [frame] } = await session.customRequest("stackTrace", { "threadId": THREAD }) as { "stackFrames": { "id": number }[] };
		const { result, variablesReference } = await session.customRequest("evaluate", { "expression": expression, "frameId": frame.id, "context": "repl" }) as { "result": string; "variablesReference": number };

		if (variablesReference === 0) {
			return { "value": result };
		}

		const { variables } = await session.customRequest("variables", { "variablesReference": variablesReference }) as { "variables": { "name": string; "value": string }[] };

		return { "value": result, "properties": variables.map(({ name, value }) => ({ "name": name, "value": value })) };
	});

	serve(hub, "debug.step", function(args) {
		const { action } = args as { "action": string };

		if (!ACTIONS.has(action)) {
			throw new Error(`The debugger has no ${action}: it's one of ${[...ACTIONS].join(", ")}.`);
		}

		const each = sessionOf(args);

		return settles(each, () => each.session.customRequest(action, { "threadId": THREAD }));
	});

	// (at a call the policy hasn't decided, as the Margin's buttons answer it: F-58)
	serve(hub, "debug.decide", function(args) {
		const { choice, value } = args as { "choice": string; "value"?: unknown };
		const each = sessionOf(args);

		if (each.reason !== "capability") {
			throw new Error("The session isn't stopped at a call, so there's nothing to decide.");
		}

		return settles(each, () => vscode.commands.executeCommand("editor.capability.decide", each.session.id, choice, undefined, value));
	});

	serve(hub, "debug.stop", function(args) {
		const each = sessionOf(args);

		return settles(each, () => vscode.debug.stopDebugging(each.session));
	});
}
