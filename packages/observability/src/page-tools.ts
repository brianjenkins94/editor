/**
 * Page tools: MCP tools a page defines and serves itself — a game's "state", "divergence", "step", the editor's
 * debugger, every page's `page_eval` — which debug-mcp registers as real MCP tools while a tab serving them is
 * connected. Everything a tab exposes to an agent is one of these.
 *
 * The wire, all on the tab's hub and addressed by its tab id (so a relay linked to several tabs reaches one):
 * - `page_tools.<tab>` (RPC) → the tab's `PageToolSpec[]`: name, description, JSON Schema input.
 * - `tool.<name>.<tab>` (RPC) → run tool `name` with the call's arguments; its result is the tool's answer.
 * - `page_tools.changed` (event, `{ tab }`) → the tab's set changed; re-read its manifest.
 */
import type { Hub } from "@brianjenkins94/hub";
import { serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

export const PAGE_TOOLS = "page_tools";
export const PAGE_TOOLS_CHANGED = "page_tools.changed";
export const PAGE_TOOL = "tool";
/** A page tool's name: what an MCP client calls it by, so the MCP-safe subset (and no dots — it's a subject token). */
export const PAGE_TOOL_NAME = /^[a-z][\d_a-z]{0,63}$/u;

export interface PageToolSpec {
	"name": string;
	"description": string;
	/** JSON Schema for the arguments — an object schema (`{ type: "object", properties, required }`). */
	"inputSchema": Record<string, unknown>;
	/** How long a caller waits for the answer (ms) unless the call passes its own `timeoutMs`. Default 30000. */
	"timeoutMs"?: number;
}

export interface PageTool extends PageToolSpec {
	/** Runs in the page; its result must be structured-clonable / JSON-safe. `signal` aborts when the caller gives up
	 *  (its timeout, or it cancelled) — pass it on to anything the tool waits for. */
	"handler": (args: Record<string, unknown>, context: { "signal": AbortSignal }) => unknown;
}

/** A tab's served page tools: unsubscribe all of it by calling it; `add` serves more (a page that learns what it is
 *  after it's observed — netsim's host, once its lobby says so). */
export type PageToolSet = (() => void) & { readonly "add": (tools: PageTool[]) => void };

/** Serve `tools` on `hub` as tab `tab`'s page tools, and announce them (and every change). */
export function servePageToolSet(hub: Hub, tab: string, tools: PageTool[]): PageToolSet {
	const specs: PageToolSpec[] = [];
	const disposers = [
		serve(hub, PAGE_TOOLS + "." + tab, () => specs)
	];
	const add = (more: PageTool[]): void => {
		for (const tool of more) {
			if (!PAGE_TOOL_NAME.test(tool.name)) {
				throw new Error(`page tool "${tool.name}": names are lowercase letters, digits and _ (starting with a letter)`);
			}
		}

		for (const { name, description, inputSchema, timeoutMs, handler } of more) {
			specs.push({
				"name": name,
				"description": description,
				"inputSchema": inputSchema,
				...timeoutMs === undefined
					? {}
					: { "timeoutMs": timeoutMs }
			});
			disposers.push(serve(hub, PAGE_TOOL + "." + name + "." + tab, async (args, { signal }) => handler((args ?? {}) as Record<string, unknown>, { "signal": signal })));
		}

		hub.publish(PAGE_TOOLS_CHANGED, { "tab": tab });
	};

	add(tools);

	return Object.assign(() => {
		for (const dispose of disposers) {
			dispose();
		}

		hub.publish(PAGE_TOOLS_CHANGED, { "tab": tab });
	}, { "add": add });
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, createRpcClient } = await import("@brianjenkins94/hub");

	// a page serves its tools' manifest and each tool under its tab id, and announces them
	{
		const hub = createHub({ "id": "page" });
		const announced: unknown[] = [];

		hub.subscribe(PAGE_TOOLS_CHANGED, function(data) {
			announced.push(data);
		});

		const dispose = servePageToolSet(hub, "t1", [
			{
				"name": "game_status",
				"description": "The match's status.",
				"inputSchema": {
					"type": "object",
					"properties": {
						"client": { "type": "string" }
					}
				},
				"handler": (args) => ({ "asked": args["client"] ?? "all" })
			}
		]);
		const rpc = createRpcClient(hub);

		assert.deepEqual(announced, [
			{ "tab": "t1" }
		]);
		assert.deepEqual(await rpc.request("page_tools.t1", undefined, { "timeoutMs": 1000 }), [
			{
				"name": "game_status",
				"description": "The match's status.",
				"inputSchema": {
					"type": "object",
					"properties": {
						"client": { "type": "string" }
					}
				}
			}
		]);
		assert.deepEqual(await rpc.request("tool.game_status.t1", { "client": "c1" }, { "timeoutMs": 1000 }), { "asked": "c1" });
		assert.deepEqual(await rpc.request("tool.game_status.t1", undefined, { "timeoutMs": 1000 }), { "asked": "all" }, "no arguments is {}");

		dispose();
		assert.deepEqual(announced, [
			{ "tab": "t1" },
			{ "tab": "t1" }
		], "withdrawing them is announced too");
		await assert.rejects(rpc.request("page_tools.t1", undefined, { "timeoutMs": 200, "waitForResponderMs": 100 }), /no responder/u);
	}

	// a tool's error comes back as the call's error
	{
		const hub = createHub();

		servePageToolSet(hub, "t2", [
			{
				"name": "broken",
				"description": "",
				"inputSchema": { "type": "object" },
				"handler": function() {
					throw new Error("nope");
				}
			}
		]);
		await assert.rejects(createRpcClient(hub).request("tool.broken.t2", {}, { "timeoutMs": 1000 }), /nope/u);
	}
}
