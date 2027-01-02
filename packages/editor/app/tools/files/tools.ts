import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const files: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 10000,
		"tool": defineTool({
			"name": "files_read",
			"config": {
				"description": "Read a workspace file, numbered as `cat -n` numbers it (`line<TAB>text`): what's open in an editor — unsaved edits included — else what's on disk. A compacted file (.clp, as each run in .silo/local/runs/<user>/ and what it saw of a file in .silo/local/values/<file>/ are) reads as its records, a line of JSON each. Returns { path, lines (in all), from, to, dirty (unsaved edits), content }. Read a long file in pieces with offset and limit; a line past 2,000 characters, as a backlog record's why is, ends in … there, unless whole.",
				"inputSchema": {
					"path": z.string().describe("The file, relative to the workspace (src/index.ts) or absolute under it (/workspace/src/index.ts)."),
					"offset": z.number().optional().describe("The 1-based line to start at (default 1)."),
					"limit": z.number().optional().describe("Lines to read (default 2000)."),
					"whole": z.boolean().optional().describe("Every line whole, however long (default false).")
				}
			},
			"handler": async ({ path, offset, limit, whole }, { signal }) => ok(request("files.read", {
				"path": path,
				"offset": offset,
				"limit": limit,
				"whole": whole
			}, signal))
		})
	},
	{
		"timeoutMs": 15000,
		"tool": defineTool({
			"name": "files_write",
			"config": {
				"description": "Make a workspace file, or replace its whole text. An open editor shows the change and undo takes it back, as if it were typed; then it's saved (format on save runs). Prefer files_edit to change part of a file. Returns { path, created, lines, fixedOnSave? }.",
				"inputSchema": {
					"path": z.string().describe("The file, relative to the workspace or absolute under it. Its folders are made as needed."),
					"content": z.string().describe("The file's whole text.")
				}
			},
			"handler": async ({ path, content }, { signal }) => ok(request("files.write", { "path": path, "content": content }, signal))
		})
	},
	{
		"timeoutMs": 15000,
		"tool": defineTool({
			"name": "files_delete",
			"config": {
				"description": "Delete a workspace file, or a folder and what's in it, as the Explorer's Delete does (an open editor of it closes). Not `.git`: the git tools change git's own files. Returns { path, folder }.",
				"inputSchema": {
					"path": z.string().describe("The file or folder, relative to the workspace or absolute under it.")
				}
			},
			"handler": async ({ path }, { signal }) => ok(request("files.delete", { "path": path }, signal))
		})
	},
	{
		"timeoutMs": 15000,
		"tool": defineTool({
			"name": "files_edit",
			"config": {
				"description": "Change part of a workspace file. In code (ts, tsx, js…) it's to what's there, as TypeScript parses it, not to its spacing: `old`, the code to replace, is found however it's laid out, though never as part of a longer name; or `in` names the thing, with no `old` for the whole of it. `new` replaces it, \"\" takes it out with its comma, line and comment, and with `at` new goes before or after it, parted as its neighbours are. It must be found once, or say all; one that would leave the file unable to parse is refused, and nothing changes. In any other file `old` is exact text. Or whole lines by files_read's numbers (lines: [from, to]): the answer has the first and last that went, to check they were the ones meant. An open editor shows the change, undo takes it back; then it's saved. Returns { path, replaced, lines?, first?, last?, fixedOnSave?: ESLint's fixes changed more of it as it was saved, diff?: what's there now, where that isn't what was sent }.",
				"inputSchema": {
					"path": z.string().describe("The file, relative to the workspace or absolute under it."),
					"in": z.union([
						z.string(),
						z.array(z.string())
					]).optional().describe("What it's to, by name: a function, class, method, variable, type or property, an import by its module, a test or call that's a statement by its string. Where a name isn't enough, from what it's in down to it: [\"Greeter\", \"greet\"]. With old, where to look."),
					"old": z.string().optional().describe("The code to replace (or lines); in what isn't code, the exact text."),
					"at": z.enum(["before", "after"]).optional().describe("Put new beside it, leaving it as it is."),
					"lines": z.array(z.number().int().positive()).length(2).optional().describe("Lines from and to (1-based, both in), replaced whole by new: end new with a line break to keep one."),
					"new": z.string().describe("What replaces it."),
					"all": z.boolean().optional().describe("Replace every occurrence (default: there must be exactly one).")
				}
			},
			"handler": async ({ path, "in": within, old, at, "new": replacement, all, lines }, { signal }) => ok(request("files.edit", {
				"path": path,
				"in": within,
				"old": old,
				"at": at,
				"new": replacement,
				"all": all,
				"lines": lines
			}, signal))
		})
	},
	{
		"timeoutMs": 120000,
		"tool": defineTool({
			"name": "files_replace",
			"config": {
				"description": "Make several edits, in one file or many, all or nothing. Each is to what files_edit's is (code by what's there or by name, other text exactly), and must be found as it says — once (the default), `count` times, or every time with `all`. None may overlap another, and each file must still parse with all of its own, or nothing changes and the answer says each one that didn't hold, and a name to send only those again by (`again`). Then it's one edit (an open editor shows it, one undo takes it back) and every file is saved. Use it for a change that spans files (a signature and its callers); for a rename or a move, code_rename and code_move. With preview, the diff it would make and nothing changed; to see what it broke once made, code_problems. Returns { files: [{ path, replaced }], replaced, fixedOnSave: the files ESLint's fixes changed further as they were saved, diff?: what those have now }, or { preview, replaced, diff }.",
				"inputSchema": {
					"edits": z.array(z.object({
						"path": z.string().optional().describe("The file, relative to the workspace or absolute under it."),
						"in": z.union([
							z.string(),
							z.array(z.string())
						]).optional().describe("What it's to, by name, as files_edit's."),
						"old": z.string().optional().describe("The code to replace, or the exact text."),
						"at": z.enum(["before", "after"]).optional().describe("Put new beside it."),
						"new": z.string().optional().describe("What replaces it."),
						"edit": z.number().optional().describe("With again: the number of the one it puts right. Alone, that one is left out."),
						"all": z.boolean().optional().describe("Replace every occurrence, however many."),
						"count": z.number().optional().describe("How many times it must be found (default 1).")
					})).describe("The replacements, in any order, each { path, old, new }."),
					"again": z.string().optional().describe("A refused batch's name, from its answer: edits then holds only the ones that didn't hold, and the rest are as they were sent."),
					"preview": z.boolean().optional().describe("Say the diff it would make, and change nothing.")
				}
			},
			"handler": async ({ edits, again, preview }, { signal }) => ok(request("files.replace", { "edits": edits, "again": again, "preview": preview }, signal))
		})
	},
	{
		"timeoutMs": 15000,
		"tool": defineTool({
			"name": "files_glob",
			"config": {
				"description": "The workspace's files a glob matches, relative to the workspace, sorted — node_modules, .git and .silo left out unless the glob names them, an installed package by its name (node_modules/zod/**/*.d.ts). Returns { files, truncated }.",
				"inputSchema": {
					"pattern": z.string().describe("A glob: src/**/*.ts, **/package.json, *.md."),
					"limit": z.number().optional().describe("At most this many (default 500).")
				}
			},
			"handler": async ({ pattern, limit }, { signal }) => ok(request("files.glob", { "pattern": pattern, "limit": limit }, signal))
		})
	},
	{
		"timeoutMs": 30000,
		"tool": defineTool({
			"name": "files_grep",
			"config": {
				"description": "Search the workspace's files for a regular expression (JavaScript syntax), line by line — open files as the editor has them. Returns { matches: [{ file, line (1-based), text }], total }.",
				"inputSchema": {
					"pattern": z.string().describe("A regular expression, e.g. `function \\w+Run`."),
					"glob": z.string().optional().describe("Only the files this glob matches, or a folder's (its path alone); default, every file but node_modules, .git and .silo. An installed package's by its name: node_modules/zod."),
					"ignoreCase": z.boolean().optional().describe("Match regardless of case."),
					"limit": z.number().optional().describe("At most this many matches (default 200); total says how many there are.")
				}
			},
			"handler": async ({ pattern, glob, ignoreCase, limit }, { signal }) => ok(request("files.grep", {
				"pattern": pattern,
				"glob": glob,
				"ignoreCase": ignoreCase,
				"limit": limit
			}, signal))
		})
	},
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "files_trace",
			"config": {
				"description": "Trace File Calls (the command): every filesystem call at one boundary, for a while, one at a time — its operation, caller, path, ms and bytes — where metrics_query's `fs` gauge has only their totals. Boundaries: provider (VS Code into the workspace), node_modules, zenfs (the workspace's store), zenfs-local, indexeddb (the write-back), changes, runtime-fs (the workers' files). It answers at once and closes on its own; do the thing, then read with logs_query (source workbench, each call a record \"<boundary> <operation>\"), or the Output channel \"File Calls\". One trace at a time; at most 10,000 calls written. Returns { tracing, until, read }.",
				"inputSchema": {
					"boundary": z.string().optional().describe("One boundary's calls (provider, zenfs, runtime-fs…); omitted, every boundary's."),
					"path": z.string().optional().describe("Only calls whose path has this text."),
					"seconds": z.number().optional().describe("How long (default 30, at most 300).")
				}
			},
			"handler": async ({ boundary, path, seconds }, { signal }) => ok(request("fs.trace", { "boundary": boundary, "path": path, "seconds": seconds }, signal))
		})
	}
];

export default files;
