/** The agent's own tool use, and what it says about the tools: what Developer: Show Agents' Tool Use shows of it, in the editor. */
import type { ToolsContext } from "./context";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { withFindings } from "../agent-audit";

export default ({ debugMcp }: ToolsContext) => [defineTool({
	"name": "agent_usage",
	"config": {
		"title": "Agent tool use",
		"description": "How agents have used their tools since `since` (kept across restarts in .silo/local/agent-tools.json): each tool's { tool, via: \"editor\" (debug-mcp's and the editor's) | \"around\" (Claude Code's own, from its hooks), calls, failures, ms, bytes, largest, linked (around: calls while an editor was linked), programs (Bash, while linked: each command's own program, how often), caught (git_commit: the commits that brought in errors, each with its first), first, last }, most used first; and `findings`, what that says about the tools: bypass (around the editor while it was linked, though an editor tool does it: `instead`), candidate (a program run often that no editor tool does: one to write, its UI first), workaround (page_eval standing in), friction (failing often), oversize (an answer too big to read whole), caught (commits that brought in errors). The editor shows the same: Developer: Show Agents' Tool Use.",
		"inputSchema": {}
	},
	"handler": async () => ok(withFindings(debugMcp.agent.usage()))
})];
