/**
 * The MCP face of the debug-mcp — the tools an agent uses to see what the live editor did WITHOUT a screenshot:
 * logs_query (point events), spans_query (timed operations, incl. still-open ones), metrics_query (the gauges sampled
 * once a second, and rates/errors/latencies derived from the spans), tree_state (which contexts are alive + what's
 * running now), and logs_wait (block until a matching record arrives, so the agent synchronizes on a real event instead
 * of polling). Every tool is named `<family>_<verb>`, its family the file it's in.
 *
 * Tools are authored with @brianjenkins94/util/mcp's model (`defineTool` + `ok`), so they read and behave like
 * every other tool in that ecosystem (same result shape, same MRTR confirm context). We mount them onto an
 * McpServer we own rather than going through `serveMcp`, because this process ALSO runs the WebSocket collector
 * — serveMcp owns the process (its own stdio / Vite dev bridge), which leaves no room for the WS server; here
 * the two share one process and one store. Its own tools are a file per family in tools/ (index.ts lists them), all
 * read-only but payloads_capture; the page tools (page-tools.ts) act on the live editor, which only links to debug-mcp
 * in dev (localhost, or `?debug`).
 */
import type { StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Transport } from "@modelcontextprotocol/server";
import type { DebugMcp } from "./server";
import { serveJobs } from "@brianjenkins94/util/mcp/jobs";
import { registerTool } from "@brianjenkins94/util/mcp/tool";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { syncPageTools } from "./page-tools";
import { createToolsContext } from "./tools/context";
import { FAMILIES } from "./tools";

/** An agent's session, served over `transport` in whichever version of the protocol it opens with. */
export function serveAgent(debugMcp: DebugMcp, transport: Transport, session?: string): StdioServerHandle {
	return serveStdio(() => createMcpServer(debugMcp), { "transport": debugMcp.agent.observe(transport, session) });
}

/** The MCP server exposing the debug-mcp's store. */
function createMcpServer(debugMcp: DebugMcp): McpServer {
	const server = new McpServer({ "name": "debug-mcp", "version": "0.0.0" }, {
		"extensions": [debugMcp.person.events]
	});
	const context = createToolsContext(debugMcp);

	for (const family of FAMILIES) {
		for (const tool of family(context)) {
			registerTool(server, tool);
		}
	}

	serveJobs(server, debugMcp.asks);

	// Everything a tab exposes — page_eval, page_query, the editor's debugger, a game's own — is a page tool, registered
	// while a tab serving it is connected (each call to ONE tab: the one named, or the only one connected — forward.ts).
	// Last, so a page can't take over any of the tools above.
	const sync = syncPageTools(server, debugMcp);

	// (one of several sessions, relayed (sessions.ts), ends before debug-mcp does: its page tools stop following the tabs)
	const previous = server.server.onclose;

	server.server.onclose = () => {
		sync.dispose();
		previous?.();
	};

	return server;
}
