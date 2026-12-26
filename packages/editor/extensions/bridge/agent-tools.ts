import { createRpcClient } from "@brianjenkins94/hub";
import * as vscode from "vscode";
import { bridgeHub } from "./hub";

// What debug-mcp answers `agent.tools` with (its agent.ts and agent-audit.ts): each tool's use, most used first, and what
// that says about the tools.
interface ToolUse { "tool": string; "via": "editor" | "around"; "calls": number; "failures": number; "ms": number; "largest": number; "linked"?: number; "last": number }
interface Finding { "kind": string; "tool": string; "said": string }
interface Usage { "since"?: number; "tools": ToolUse[]; "findings": Finding[] }

const ICONS: Record<string, string> = {
	"bypass": "arrow-swap",
	"candidate": "lightbulb",
	"workaround": "tools",
	"friction": "error",
	"oversize": "file-binary",
	"caught": "bug"
};

const ASKING = { "timeoutMs": 10_000, "waitForResponderMs": 3000 };

// (how long, in a unit that reads)
function took(ms: number): string {
	return ms < 1000
		? `${String(Math.round(ms))} ms`
		: `${(ms / 1000).toFixed(1)} s`;
}

// How agents have used their tools, as debug-mcp's agent_usage answers it: what it says about the tools first, a gap to
// build or a tool that keeps failing, then each tool, most used first, through the editor or around it.
export function registerAgentTools(context: vscode.ExtensionContext): void {
	const rpc = createRpcClient(bridgeHub);

	context.subscriptions.push(vscode.commands.registerCommand("editor.agentTools.show", async function() {
		const usage = await (rpc.request("agent.tools", undefined, ASKING) as Promise<Usage>).catch(() => undefined);

		if (usage === undefined) {
			void vscode.window.showInformationMessage("No agent's tool use to show: debug-mcp isn't connected to this editor.");

			return;
		}

		const items: vscode.QuickPickItem[] = [
			...usage.findings.length === 0
				? []
				: [
						{ "label": "What it says", "kind": vscode.QuickPickItemKind.Separator },
						...usage.findings.map((finding) => ({
							"label": `$(${ICONS[finding.kind] ?? "info"}) ${finding.said}`,
							"description": finding.kind
						}))
					],
			{ "label": "Each tool", "kind": vscode.QuickPickItemKind.Separator },
			...usage.tools.map((use) => ({
				"label": use.tool,
				"description": `${String(use.calls)} calls${use.failures > 0
					? `, ${String(use.failures)} failed`
					: ""}, ${took(use.ms / use.calls)} each`,
				"detail": `${use.via === "editor"
					? "Through the editor"
					: `Around the editor${use.linked === undefined
						? ""
						: `, ${String(use.linked)} while one was linked`}`}; its largest answer ${String(Math.round(use.largest / 1000))} KB; last ${new Date(use.last).toLocaleString()}`
			}))
		];

		await vscode.window.showQuickPick(items, {
			"title": `Agents' tool use${usage.since === undefined
				? ""
				: ` since ${new Date(usage.since).toLocaleDateString()}`}`,
			"placeHolder": usage.tools.length === 0
				? "No agent has used a tool yet."
				: "Find a tool",
			"matchOnDescription": true
		});
	}));
}
