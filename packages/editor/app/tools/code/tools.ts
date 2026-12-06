import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const code: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 1_800_000,
		"tool": defineTool({
			"name": "code_parses",
			"config": {
				"description": "BABLR: Check Which Files Parse (the command): every code file under a folder parsed by BABLR, one at a time, and how much its grammar takes — files and lines — with each file it can't parse and why (a warning on it in Problems too: nothing attaches to code BABLR can't parse). A file is kept by its content, so asking again is quick. Returns { path, files, parsed, lines, parsedLines, ms, cancelled?, unparsable: [{ file, lines, why }] }.",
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
	}
];

export default code;
