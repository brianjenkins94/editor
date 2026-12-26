import type { McpTool, ToolContext } from "@brianjenkins94/util/mcp/tool";

// How long a slow tool's call goes before it answers with how it's going, and goes on.
export const YIELD_MS = 45_000;

export interface EditorTool {
	"tool": McpTool;
	"timeoutMs"?: number;
}

export interface ToolHost {
	// (given the call's context rather than its signal, what's said of how it's going is passed on)
	"request": (name: string, args: unknown, context: AbortSignal | Pick<ToolContext, "progress" | "signal">, timeoutMs?: number, timeoutMessage?: string) => Promise<unknown>;
}

export type ToolFamily = (host: ToolHost) => EditorTool[];
