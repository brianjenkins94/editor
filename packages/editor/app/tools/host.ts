import type { McpTool } from "@brianjenkins94/util/mcp/tool";

export interface EditorTool {
	"tool": McpTool;
	"timeoutMs"?: number;
}

export interface ToolHost {
	"request": (name: string, args: unknown, signal: AbortSignal, timeoutMs?: number, timeoutMessage?: string) => Promise<unknown>;
}

export type ToolFamily = (host: ToolHost) => EditorTool[];
