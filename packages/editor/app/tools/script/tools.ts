import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const script: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 310_000,
		"tool": defineTool({
			"name": "script_run",
			"config": {
				"description": "Run a script, a file in the workspace you've written, as Run File does: in the editor's debugger, under the capability gate and the policy, kept as a run. Reading files is allowed; a write (or another call) the policy hasn't decided stops the run on its line and asks a person in the Margin: you get { output, asking: { capability, callee, resource, line, answer } } and the run waits there for them, so say what it's asking rather than waiting. Otherwise { output, exit, error? } when it ends, { output, stopped } if it was stopped, or { output, running } past timeoutMs (runs_list lists it, runs_stop stops it). output is what it printed, its last 500 lines.",
				"inputSchema": {
					"path": z.string().describe("The script's file: relative to the workspace (scripts/count.ts) or absolute under it."),
					"timeoutMs": z.number().int().positive().optional().describe("How long to wait for it (default 60 000, at most 300 000); past it, it goes on running.")
				}
			},
			"handler": async ({ path, timeoutMs }, { signal }) => ok(request("run.file", { "path": path, "timeoutMs": timeoutMs }, signal, 310_000))
		})
	}
];

export default script;
