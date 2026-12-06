import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const decisions: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 60_000,
		"tool": defineTool({
			"name": "decisions_for",
			"config": {
				"description": "Before changing something, what's been decided about it, as Backlog: What's Been Decided About… shows it: the features whose backlog records own it, claim it as a way in or name it (removed ones from the archive too, with where each went), the decisions about those features or naming it, and each line of the docs (*.md) naming it, under its heading. Give a file's path from the workspace's root, or a name (an identifier, a command, a hub request, a feature's id). Returns { target, features: [{ id, title, how, archived?, parked?, went? }], decisions: [{ id, title, decision, features, archived? }], docs: [{ doc, line, heading, text }], counts: { docs } }.",
				"inputSchema": {
					"target": z.string().describe("A file's path, or a name: an identifier, a command, a hub request, a feature's id.")
				}
			},
			"handler": async ({ target }, { signal }) => ok(request("decisions.for", { "target": target }, signal))
		})
	}
];

export default decisions;
