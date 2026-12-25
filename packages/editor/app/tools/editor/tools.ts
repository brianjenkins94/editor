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
	}
];

export default editor;
