import * as vscode from "vscode";

interface Request { "seq": number; "type": "request"; "command": string; "arguments"?: Record<string, unknown> }

export type Step = "continue" | "next" | "stepIn" | "stepOut";

export interface Variable { "name": string; "value": string; "type": string; "variablesReference": number }

export type Snapshot = { "name": string; "line": number; "column": number; "scopes": { "name": string; "reference": number }[] }[];

export type ToWorker = { "type": "launch"; "source": string; "lines": number[] } | { "type": "step"; "step": Step } | { "type": "variables"; "seq": number; "reference": number };

export type WorkerEvent = { "type": "output"; "text": string } | { "type": "stopped"; "snapshot": Snapshot } | { "type": "variables"; "seq": number; "variables": Variable[] } | { "type": "terminated" };

export class DebugAdapter extends vscode.Disposable implements vscode.DebugAdapter {
	private readonly sent = new vscode.EventEmitter<vscode.DebugProtocolMessage>();

	public readonly onDidSendMessage = this.sent.event;

	private seq = 0;
	private program = "";
	private lines: number[] = [];
	private step: Step = "continue";
	private snapshot: Snapshot = [];
	private readonly pending = new Map<number, Request>();
	private worker: Worker;

	public constructor() {
		super(() => undefined);
	}

	public handleMessage(message: vscode.DebugProtocolMessage): void {
		const request = message as Request;

		switch (request.command) {
			case "initialize":
				this.respond(request, { "supportsConfigurationDoneRequest": true });
				this.event("initialized");
				break;

			case "launch":
				this.program = request.arguments["program"] as string;
				this.respond(request);
				break;

			case "setBreakpoints": {
				const breakpoints = request.arguments["breakpoints"] as { "line": number }[];

				this.lines = breakpoints.map((breakpoint) => breakpoint.line);
				this.respond(request, {
					"breakpoints": this.lines.map((line) => ({ "verified": true, "line": line }))
				});
				break;
			}

			case "configurationDone":
				this.respond(request);
				void this.run();
				break;

			case "threads":
				this.respond(request, {
					"threads": [
						{ "id": 1, "name": "main" }
					]
				});
				break;

			case "stackTrace":
				this.respond(request, {
					"stackFrames": this.snapshot.map((frame, index) => ({
						"id": index + 1,
						"name": frame.name,
						"line": frame.line,
						"column": frame.column,
						"source": { "path": this.program }
					})),
					"totalFrames": this.snapshot.length
				});
				break;

			case "scopes":
				this.respond(request, {
					"scopes": this.snapshot[(request.arguments["frameId"] as number) - 1].scopes.map((scope) => ({
						"name": scope.name,
						"variablesReference": scope.reference,
						"expensive": false
					}))
				});
				break;

			case "variables":
				this.pending.set(request.seq, request);
				this.worker.postMessage({ "type": "variables", "seq": request.seq, "reference": request.arguments["variablesReference"] as number } satisfies ToWorker);
				break;

			case "continue":
			case "next":
			case "stepIn":
			case "stepOut":
				this.step = request.command;
				this.worker.postMessage({ "type": "step", "step": this.step } satisfies ToWorker);
				this.respond(request, { "allThreadsContinued": true });
				break;

			case "disconnect":
				this.respond(request);
				break;

			default:
				throw new Error("Not yet implemented.");
		}
	}

	public override dispose(): void {
		this.sent.dispose();
	}

	private async run(): Promise<void> {
		const source = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.file(this.program)));

		this.worker = new Worker(new URL("../extensions/tsval/worker.js", location.href), { "type": "module" });

		this.worker.addEventListener("message", (event: MessageEvent<WorkerEvent>) => {
			switch (event.data.type) {
				case "output":
					this.event("output", { "category": "stdout", "output": event.data.text });
					break;

				case "stopped":
					this.snapshot = event.data.snapshot;
					this.event("stopped", {
						"reason": this.step === "continue"
							? "breakpoint"
							: "step",
						"threadId": 1
					});
					break;

				case "variables":
					this.respond(this.pending.get(event.data.seq), { "variables": event.data.variables });
					this.pending.delete(event.data.seq);
					break;

				case "terminated":
					this.worker.terminate();
					this.event("terminated");
					break;

				default:
					throw new Error("Not yet implemented.");
			}
		});

		this.worker.postMessage({ "type": "launch", "source": source, "lines": this.lines } satisfies ToWorker);
	}

	private respond(request: Request, body?: Record<string, unknown>): void {
		this.send({
			"type": "response",
			"request_seq": request.seq,
			"command": request.command,
			"success": true,
			"body": body
		});
	}

	private event(event: string, body?: Record<string, unknown>): void {
		this.send({ "type": "event", "event": event, "body": body });
	}

	private send(message: Record<string, unknown>): void {
		this.seq += 1;
		this.sent.fire({ "seq": this.seq, ...message });
	}
}
