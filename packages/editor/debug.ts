import type { Logger, Span } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { exitOf, runInWorker } from "./run";

// The debug protocol's messages (the Debug Adapter Protocol), as far as this adapter reads them.
interface Request { "seq": number; "type": "request"; "command": string; "arguments"?: Record<string, unknown> }

// One debug session, as its adapter keeps it.
interface Session {
	"vscode": typeof vscodeApi;
	"buffer": SharedArrayBuffer | undefined;
	"span": Span;
	"event": (event: string, body?: unknown) => void;
	// (what to do once the request being answered has its response: an event that must come after it)
	"then": (next: () => void) => void;
	// (the file launch was given, run once the configuration's done)
	"program"?: string;
	"stop"?: () => void;
}

type Handler = (session: Session, args: Record<string, unknown>) => unknown;

// What the adapter answers of each request: the body of its response, or a throw, which answers it as failed. A request
// it has no handler for is one the debugger doesn't do.
const REQUESTS: Record<string, Handler> = {
	"initialize": function(session) {
		session.then(function() {
			session.event("initialized");
		});

		return { "supportsConfigurationDoneRequest": true };
	},
	"launch": function(session, args) {
		if (session.buffer === undefined) {
			throw new Error("Run runs a program in a worker, which reads the workspace the editor shares with it, and this page can't share it: it isn't cross-origin isolated.");
		}

		session.program = args["program"] as string;

		return undefined;
	},
	"setBreakpoints": function() {
		throw new Error("Not yet implemented.");
	},
	// The program runs once the breakpoints are set, and what it logs is the Debug Console's.
	"configurationDone": function(session) {
		const { vscode, buffer, program, span } = session;
		const { "promise": stopped, resolve } = Promise.withResolvers<void>();

		session.stop = resolve;
		session.then(function() {
			void runInWorker(vscode, vscode.Uri.file(program), buffer, "Run", {
				"log": function(line) {
					session.event("output", { "category": "stdout", "output": line + "\n" });
				},
				"stopped": stopped
			}, span).then(function(result) {
				if (result !== undefined && "error" in result) {
					session.event("output", { "category": "stderr", "output": result.error + "\n" });
				}

				session.event("exited", {
					"exitCode": exitOf(result)
				});
				session.event("terminated");
			}, function(error: unknown) {
				session.event("output", { "category": "stderr", "output": (error as Error).message + "\n" });
				session.event("terminated");
			});
		});

		return undefined;
	},
	// (a program is one thread)
	"threads": function(session) {
		return {
			"threads": [
				{
					"id": 1,
					"name": session.vscode.workspace.asRelativePath(session.program ?? "")
				}
			]
		};
	},
	"stackTrace": function() {
		throw new Error("Not yet implemented.");
	},
	"scopes": function() {
		throw new Error("Not yet implemented.");
	},
	"variables": function() {
		throw new Error("Not yet implemented.");
	},
	"continue": function() {
		throw new Error("Not yet implemented.");
	},
	"next": function() {
		throw new Error("Not yet implemented.");
	},
	"stepIn": function() {
		throw new Error("Not yet implemented.");
	},
	"stepOut": function() {
		throw new Error("Not yet implemented.");
	},
	"stepBack": function() {
		throw new Error("Not yet implemented.");
	},
	"pause": function() {
		throw new Error("Not yet implemented.");
	},
	// (Stop, or the session's end: a program still running is stopped, and kept as stopped)
	"disconnect": function(session) {
		session.stop?.();

		return undefined;
	}
};

// A session's adapter: VS Code hands it the session's requests, and it answers each and says what happened.
function adapterOf(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, span: Span): vscodeApi.DebugAdapter {
	const sent = new vscode.EventEmitter<vscodeApi.DebugProtocolMessage>();
	let seq = 0;
	let next: (() => void)[] = [];

	function send(message: Record<string, unknown>): void {
		seq += 1;
		sent.fire({ "seq": seq, ...message });
	}

	function respond(request: Request, answered: { "body": unknown } | { "failed": string }): void {
		send({
			"type": "response",
			"request_seq": request.seq,
			"command": request.command,
			"success": "body" in answered,
			..."body" in answered
				? { "body": answered.body }
				: { "message": answered.failed }
		});

		const after = next;

		next = [];

		for (const each of after) {
			each();
		}
	}

	const session: Session = {
		"vscode": vscode,
		"buffer": buffer,
		"span": span,
		"event": function(event, body) {
			send({ "type": "event", "event": event, "body": body });
		},
		"then": function(each) {
			next.push(each);
		}
	};

	return Object.assign(new vscode.Disposable(function() {
		sent.dispose();
		span.end();
	}), {
		"onDidSendMessage": sent.event,
		"handleMessage": function(message: vscodeApi.DebugProtocolMessage) {
			const request = message as Request;

			if (request.type !== "request") {
				return;
			}

			const handler = REQUESTS[request.command];

			if (handler === undefined) {
				respond(request, { "failed": `The debugger doesn't do ${request.command}.` });

				return;
			}

			void (async function() {
				try {
					respond(request, { "body": await handler(session, request.arguments ?? {}) });
				} catch (error) {
					respond(request, {
						"failed": error instanceof Error
							? error.message
							: String(error)
					});
				}
			})();
		}
	});
}

// F5 runs the open file under the debugger, in Run File's worker (D-3): a session of the debug type tsval, whose adapter
// runs in the workbench.
export function installDebugger(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, parent: Logger): void {
	vscode.debug.registerDebugConfigurationProvider("tsval", {
		// (F5 with no launch configuration runs the open file)
		"resolveDebugConfiguration": function(_folder, config) {
			if (config.type !== undefined) {
				return config;
			}

			const document = vscode.window.activeTextEditor?.document;

			if (document === undefined) {
				void vscode.window.showErrorMessage("Run runs the file open in the editor, and none is.");

				return undefined;
			}

			return {
				"type": "tsval",
				"request": "launch",
				"name": `Run ${vscode.workspace.asRelativePath(document.uri)}`,
				"program": document.uri.path
			};
		}
	});
	vscode.debug.registerDebugAdapterDescriptorFactory("tsval", {
		"createDebugAdapterDescriptor": function(session) {
			return new vscode.DebugAdapterInlineImplementation(adapterOf(vscode, buffer, parent.span("editor.debug.session", { "name": session.name })));
		}
	});
}
