import type { Hub } from "@brianjenkins94/hub";
import type { PageTool } from "@brianjenkins94/observability";
import type { ToolContext } from "@brianjenkins94/util/mcp/tool";
import type { EditorTool, ToolHost } from "./host";
import { createRpcClient, RpcError } from "@brianjenkins94/hub";
import { z } from "zod";

const RESPONDER_MS = 3000;

const unavailable = (what: string) => (): Promise<never> => Promise.reject(new Error(`a page tool can't ${what}`));

export function createToolHost(hub: Hub): ToolHost {
	const rpc = createRpcClient(hub);

	return {
		"request": async (name, args, context, timeoutMs, timeoutMessage) => {
			const options = { "timeoutMs": timeoutMs ?? Infinity, "waitForResponderMs": RESPONDER_MS };

			try {
				return await rpc.request(name, args, "progress" in context
					? {
							...options,
							"signal": context.signal,
							"onProgress": (said) => { context.progress(0, undefined, String(said)); }
						}
					: { ...options, "signal": context });
			} catch (error) {
				if (error instanceof RpcError && error.code === "timeout" && timeoutMessage !== undefined) {
					throw new Error(timeoutMessage, { "cause": error });
				}

				throw error;
			}
		}
	};
}

export function toPageTools(tools: EditorTool[]): PageTool[] {
	return tools.map(({ tool, timeoutMs }) => ({
		"name": tool.name,
		"description": tool.config.description,
		"inputSchema": z.toJSONSchema(z.object(tool.config.inputSchema as z.ZodRawShape)),
		...timeoutMs === undefined
			? {}
			: { "timeoutMs": timeoutMs },
		...tool.config.yieldMs === undefined
			? {}
			: { "yieldMs": tool.config.yieldMs },
		"handler": async (args, { signal, progress }) => {
			const context: ToolContext = {
				"signal": signal,
				"elicit": unavailable("ask for input"),
				"confirm": unavailable("ask the person"),
				"addTool": () => { throw new Error("a page tool can't add tools"); },
				"updateTool": () => { throw new Error("a page tool can't update tools"); },
				"progress": (_count, _total, said) => { progress(said); },
				"confidence": () => undefined
			};

			return tool.handler(args, context);
		}
	}));
}
