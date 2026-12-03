import * as vscode from "vscode";

interface Request { "seq": number; "type": "request"; "command": string; "arguments"?: Record<string, unknown> }

export type WorkerEvent = { "type": "output"; "text": string } | { "type": "terminated" };

export class DebugAdapter extends vscode.Disposable implements vscode.DebugAdapter {
	private readonly sent = new vscode.EventEmitter<vscode.DebugProtocolMessage>();

	public readonly onDidSendMessage = this.sent.event;

	private seq = 0;
	private program = "";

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
		const worker = new Worker(new URL("../extensions/tsval/worker.js", location.href), { "type": "module" });

		worker.addEventListener("message", (event: MessageEvent<WorkerEvent>) => {
			if (event.data.type === "output") {
				this.event("output", { "category": "stdout", "output": event.data.text });
			} else {
				worker.terminate();
				this.event("terminated");
			}
		});

		worker.postMessage({ "source": source });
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
