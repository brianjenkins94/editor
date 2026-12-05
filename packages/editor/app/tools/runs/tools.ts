import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const runs: ToolFamily = ({ request }) => [
	{
		"tool": defineTool({
			"name": "runs_list",
			"config": {
				"description": "What's running in the editor, and what ran lately: every terminal's runs — a SERVICE runs until stopped (a dev server: `vite`, `npm run dev`, with its preview port), a TASK runs to completion (a `node` script) — each with its id, title, cwd, the terminal it came from, state (running / exited / failed / stopped), start and end times and exit code.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("runs.list", undefined, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "runs_stop",
			"config": {
				"description": "Stop a running run (its id from runs_list). A test file's run (runs_tests') stops the whole run of tests it's in, the files after it not run, as Ctrl+C stops node --test. Returns { stopped }.",
				"inputSchema": {
					"id": z.string().describe("The run's id.")
				}
			},
			"handler": async ({ id }, { signal }) => ok({ "stopped": await request("runs.stop", { "id": id }, signal) })
		})
	}
];

export default runs;
