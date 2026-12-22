import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";

const work: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 120_000,
		"tool": defineTool({
			"name": "work_list",
			"config": {
				"description": "What's to do, as the Backlog pane's To do shows it and `backlog check` prints it: the workspace's records read by backlog, with git's tracked files and the kept runs. Returns { summary (the work line), errors (the records' errors), features: [{ id, title, state, items }] (each item { part: decide | regressed | planned | finding, label (a finding's rule), says, title? (what to change, the code or the decision) }), repository (findings about no feature), parked: [{ id, title, why }] }.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("backlog.work", undefined, signal))
		})
	}
];

export default work;
