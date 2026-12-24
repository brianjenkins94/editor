// Said by the editor's page (main.tsx) once a debug-mcp is linked, or at once where the address asks for one (?debug), so
// the pane says why it isn't, and again as it relinks: which tab this is to it, and
// where it is, so the shell's inspector shows and holds the calls made to this tab (shell/agent.ts).
export const AGENT_LINKED = "agent.linked";

export interface AgentLinked {
	"tab": string;
	"url": string;
}
