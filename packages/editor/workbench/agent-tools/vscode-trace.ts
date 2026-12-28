import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "../extensions";
import { serve } from "@brianjenkins94/hub";
import { traceLog } from "@brianjenkins94/monaco-vscode-api/main";

const TRACE_SECONDS = 30;
const TRACE_MOST = 300;
const MOST_MESSAGES = 10_000;

export const vscodeTraceExtension: OwnExtension = {
	"name": "vscode-trace",
	"contributes": {
		"commands": [
			{
				"command": "editor.vscode.trace",
				"title": "Trace a VS Code Component…",
				"category": "Editor"
			}
		]
	}
};

// What VS Code's own code logs at its trace level, which it otherwise drops, for a while: the messages having some text, as
// each starts with its component's name, in brackets (F-118).
export function installVscodeTrace(hub: Hub, vscode: typeof vscodeApi, log: Logger): void {
	const output = vscode.window.createOutputChannel("VS Code Trace");
	let until: number | undefined;

	function trace(component: string, seconds: number): { "tracing": string; "until": string } {
		if (until !== undefined) {
			throw new Error(`a trace is open until ${new Date(until).toISOString()}`);
		}

		const lasting = Math.min(seconds > 0 ? seconds : TRACE_SECONDS, TRACE_MOST);
		const wanted = component.toLowerCase();
		const span = log.span("editor.workbench.agent-tools.vscode-trace.window", { "component": component, "seconds": lasting });
		let messages = 0;
		let seeing = false;

		until = Date.now() + lasting * 1000;
		output.appendLine(`— ${component}, for ${String(lasting)} s`);

		// (writing one down can have VS Code log another)
		void traceLog((message) => !seeing && message.toLowerCase().includes(wanted), (level, message) => {
			messages += 1;

			if (messages > MOST_MESSAGES) {
				return;
			}

			seeing = true;

			try {
				span.info(message, { "level": level });
				output.appendLine(`${new Date().toISOString().slice(11, 23)} ${level} ${message}`);
			} finally {
				seeing = false;
			}
		}, lasting * 1000).finally(() => {
			until = undefined;
			output.appendLine(`— ${String(messages)} messages${messages > MOST_MESSAGES ? `, the first ${String(MOST_MESSAGES)} written` : ""}`);
			span.end({ "count": messages });
		});

		return { "tracing": component, "until": new Date(until).toISOString() };
	}

	vscode.commands.registerCommand("editor.vscode.trace", async () => {
		const component = await vscode.window.showInputBox({ "title": "Trace a VS Code Component", "prompt": "Text its messages have", "placeHolder": "text file model, extension host, keybindingservice…" });

		if (component === undefined || component.trim() === "") {
			return;
		}

		try {
			trace(component.trim(), TRACE_SECONDS);
			output.show(true);
		} catch (error) {
			void vscode.window.showWarningMessage("Trace a VS Code Component: " + (error instanceof Error ? error.message : String(error)));
		}
	});

	serve(hub, "vscode.trace", (args) => {
		const { component, seconds } = (args ?? {}) as { "component"?: unknown; "seconds"?: unknown };

		if (typeof component !== "string" || component.trim() === "") {
			throw new TypeError("vscode.trace takes { component, seconds? }: text its messages have (text file model, say), how long");
		}

		return { ...trace(component.trim(), typeof seconds === "number" ? seconds : TRACE_SECONDS), "read": "logs_query (source workbench): each message a record in the span editor.workbench.vscode-trace.window; or the Output channel \"VS Code Trace\"" };
	});
}
