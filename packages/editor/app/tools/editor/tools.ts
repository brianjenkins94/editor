import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const editor: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "editor_state",
			"config": {
				"description": "What the person has in front of them in the editor: ask before acting on \"this file\", \"this line\" or \"what I selected\". Returns { active?: { path, line, column, selected: [{ from, to, text }], visible: [{ from, to }] } (the code editor last used, its lines from 1, and nothing selected but a cursor as selected: []), tabs: [{ path or label, group, active, dirty, preview, comparedWith? }], unsaved: the files with changes not on disk yet }. files_read shows an unsaved file's text as it's on screen.",
				"inputSchema": {}
			},
			"handler": async (_, { signal }) => ok(request("editor.state", {}, signal))
		})
	},
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "editor_problems",
			"config": {
				"description": "What the Problems view lists now, whoever found it (TypeScript, ESLint, BABLR, an extension), errors first. It reads what's there, mostly of the files open; code_problems checks files, and those importing them, afresh. Returns { problems: [{ path, line, column, severity (error, warning, info or hint), source?, code?, message }], errors, warnings, total }, problems at most 200 of the total.",
				"inputSchema": {
					"path": z.string().optional().describe("Only this file's, or this folder's, relative to the workspace.")
				}
			},
			"handler": async ({ path }, { signal }) => ok(request("editor.problems", { "path": path }, signal))
		})
	},
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "editor_trace",
			"config": {
				"description": "Trace a VS Code Component (the command): what VS Code's own code says while it works, at its trace level, which it otherwise drops, for when the editor did something and nothing says why: a save that didn't finish, a key that did nothing, an extension that didn't start. It keeps the messages with some text in them, each starting with its component's name: \"text file model\" (saves, what's unsaved), \"extension host\", \"keybindingservice\" (what a key ran), \"configuration\". It answers at once and closes on its own; do the thing, then read with logs_query (source workbench, in the span editor.workbench.vscode-trace.window), or the Output channel \"VS Code Trace\". One trace at a time; at most 10,000 messages written. Returns { tracing, until, read }.",
				"inputSchema": {
					"component": z.string().describe("Text its messages have, in any case."),
					"seconds": z.number().optional().describe("How long (default 30, at most 300).")
				}
			},
			"handler": async ({ component, seconds }, { signal }) => ok(request("vscode.trace", { "component": component, "seconds": seconds }, signal))
		})
	}
];

export default editor;
