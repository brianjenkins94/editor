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
	}
];

export default code;
