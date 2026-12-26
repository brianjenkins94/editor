import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { YIELD_MS } from "../host";

const code: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 1_800_000,
		"tool": defineTool({
			"name": "code_parses",
			"config": {
				"description": "BABLR: Check Which Files Parse (the command): every code file under a folder parsed by BABLR, one at a time, and how much its grammar takes — files and lines — with each file it can't parse and why (a warning on it in Problems too: nothing attaches to code BABLR can't parse). A file is kept by its content, so asking again is quick. Returns { path, files, parsed, lines, parsedLines, ms, cancelled?, unparsable: [{ file, lines, why }] }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"path": z.string().describe("The folder, from the workspace's root (\"\" for all of it)."),
					"exclude": z.string().optional().describe("A glob of files to leave out, from the folder (node_modules always is): \"**/test/**\", say.")
				}
			},
			"handler": async ({ path, exclude }, { signal }) => ok(request("bablr.check", { "path": path, "exclude": exclude }, signal))
		})
	},
	{
		"timeoutMs": 120_000,
		"tool": defineTool({
			"name": "code_reach",
			"config": {
				"description": "What a way into the program reaches (a command, hub request, agent tool, setting, view…) before you change, move or take it out, as History: What a Way In Reaches… and the lightbulb on its registration show it: the features whose records claim it (or own where it's registered), where it's registered, what only it reaches (declarations, lines, files that would go whole) and its code left by hand in files it shares, and every place in code, tests and docs naming it (a hub request's requesters, a command's callers). Give its key (`hub request|code.reach`) or its id (`code.reach`); an id more than one way in has, or none, answers with matches to choose from. Read from the program as it is now, edits included. Returns { way: { key, facet, id, sides }, features, registered, frees: { declarations, files, lines, bytes }, byHand, named, tests, docs (each [{ file, line, text }]), counts } or { matches }.",
				"inputSchema": {
					"target": z.string().describe("A way in's key (facet|id) or its id.")
				}
			},
			"handler": async ({ target }, { signal }) => ok(request("code.reach", { "target": target }, signal))
		})
	},
	{
		"timeoutMs": 600_000,
		"tool": defineTool({
			"name": "code_problems",
			"config": {
				"description": "What TypeScript finds in files and in the files importing them, and ESLint in the files themselves: run it after an edit, as Problems: Check What Changed and What Imports It does, instead of tsc and eslint. Without paths, the files changed since the last commit; a deleted one is checked by what imported it. The errors, and how many warnings there are; the warnings too when asked. The first call waits for both to load the project. `unchecked` is the files no project holds, and those importing them past 100 files. Returns { problems: [{ file, line, column, source, code, severity, message }], errors, warnings, checked, unchecked }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"paths": z.array(z.string()).optional().describe("Code files, relative to the workspace; without, the ones changed."),
					"warnings": z.boolean().optional().describe("The warnings too, not only how many (default false).")
				}
			},
			"handler": async ({ paths, warnings }, { signal }) => ok(request("code.problems", { "paths": paths, "warnings": warnings }, signal))
		})
	},
	{
		"timeoutMs": 600_000,
		"tool": defineTool({
			"name": "code_made",
			"config": {
				"description": "The problems the change since the last commit made, and those it fixed, as Problems: What the Change Made and Fixed… lists them: what code_problems finds in the files changed and those importing them, warnings too, beside what would be found had nothing changed. So a file full of old warnings says only the new one. `by` is the changed files a problem is down to: its own, or the ones its file imports. Returns { made, fixed, unchecked }, each problem as code_problems gives it.",
				"yieldMs": YIELD_MS,
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("code.made", undefined, signal))
		})
	},
	{
		"timeoutMs": 600_000,
		"tool": defineTool({
			"name": "code_references",
			"config": {
				"description": "Where a name is used, as Find All References finds it: TypeScript's answer, not a text search, so a same-named thing elsewhere isn't in it. Its declaration is. Returns { name, places: [{ file, line, text }], total }.",
				"inputSchema": {
					"path": z.string().describe("The file, relative to the workspace."),
					"line": z.number().describe("The line the name is on (1-based)."),
					"name": z.string().describe("The name on that line: a variable, function, class, member, import…")
				}
			},
			"handler": async ({ path, line, name }, { signal }) => ok(request("code.references", { "path": path, "line": line, "name": name }, signal))
		})
	},
	{
		"timeoutMs": 600_000,
		"tool": defineTool({
			"name": "code_rename",
			"config": {
				"description": "Rename a name everywhere it's used, as Rename Symbol does: its declaration, every use, import and export, in one edit an undo takes back, every file saved. Text that only mentions it (a comment, a record, a string) isn't changed. Returns { renamed, to, changes, files, fixedOnSave: the files ESLint's fixes changed further as they were saved }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"path": z.string().describe("The file, relative to the workspace."),
					"line": z.number().describe("The line the name is on (1-based)."),
					"name": z.string().describe("The name on that line: a variable, function, class, member, import…"),
					"to": z.string().describe("The new name.")
				}
			},
			"handler": async ({ path, line, name, to }, { signal }) => ok(request("code.rename", {
				"path": path,
				"line": line,
				"name": name,
				"to": to
			}, signal))
		})
	},
	{
		"timeoutMs": 600_000,
		"tool": defineTool({
			"name": "code_move",
			"config": {
				"description": "Move or rename a file or folder, as a move in the Explorer does: every file importing it follows, and so do its own relative imports, each file it changed saved. Text naming the path (a record, a package.json) isn't changed. Where TypeScript can't say what imports it, nothing is moved. Returns { moved, to, files: the ones whose imports changed, fixedOnSave: those ESLint's fixes changed further as they were saved }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"from": z.string().describe("The file or folder, relative to the workspace."),
					"to": z.string().describe("Where it goes, relative to the workspace; nothing may be there.")
				}
			},
			"handler": async ({ from, to }, { signal }) => ok(request("code.move", { "from": from, "to": to }, signal))
		})
	}
];

export default code;
