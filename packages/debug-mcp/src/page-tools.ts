/**
 * Page tools, live: a connected tab can define its own MCP tools (observability's page-tools.ts — a game's "state",
 * "divergence", "step"). This keeps the MCP server's tool list in step with them: it reads every tab's
 * `page_tools.<tab>` manifest and registers each tool with util/mcp's `updateTool` (which adds it to the live server
 * and notifies the client, tools/list_changed), forwarding calls to `tool.<name>.<tab>`. Each gets a `tab` argument
 * for when several tabs serve it. A call waits as long as the call (`timeoutMs`) or the tool says (PageToolSpec), and
 * cancels the page's work when it gives up.
 *
 * Re-read when a tab announces a change (`page_tools.changed`) and when tabs come or go — and again shortly after when a
 * linked tab didn't answer in time (a page busy starting up), until it does. A tool no connected tab serves any more is
 * removed (the client is told: tools/list_changed).
 */
import type { ToolResult } from "@brianjenkins94/util/mcp/tool";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PageToolSpec } from "../../observability/src/page-tools";
import type { DebugMcp } from "./server";
import { defineTool, fail, ok, removeTool, toolNames, updateTool } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { PAGE_TOOL, PAGE_TOOL_NAME, PAGE_TOOL_STEP, PAGE_TOOLS, PAGE_TOOLS_CHANGED } from "../../observability/src/page-tools";
import { judged } from "./asks";
import { isPicture } from "./exchanges";
import { callTab, resolveTab } from "./forward";
import { chosen } from "./hold";

const REFRESH_MS = 200;
/** A read that missed a tab is tried again after this long, up to RETRIES times in a row. */
const RETRY_MS = 1000;
const RETRIES = 10;
const CALL_MS = 30_000;
const GRACE_MS = 1000;

/** The raw zod shape for a tool's JSON Schema input (util's tools take a shape). An unusable schema: no arguments. */
function shapeOf(schema: Record<string, unknown>): Record<string, z.ZodType> {
	try {
		const parsed = z.fromJSONSchema(schema);

		return parsed instanceof z.ZodObject
			? parsed.shape
			: {};
	} catch {
		return {};
	}
}

export interface PageToolSync {
	/** Re-read every connected tab's page tools now (what the triggers schedule). */
	"refresh": () => Promise<void>;
	"dispose": () => void;
}

/** Keep `server`'s page tools in step with the tabs linked to `debugMcp`. Call once debug-mcp's own tools are on it. */

/** An answer that's already a tool's result (`ok` / `fail`): its content parts, each text or a picture. */
function isToolResult(answer: unknown): answer is ToolResult {
	return typeof answer === "object" && answer !== null && Array.isArray((answer as ToolResult).content) && (answer as ToolResult).content.every((part) => typeof part === "object" && part !== null && (isPicture(part) || (part.type === "text" && typeof part.text === "string")));
}

export function syncPageTools(server: McpServer, debugMcp: DebugMcp): PageToolSync {
	// debug-mcp's own tools, already on `server`: a page may not take one over.
	const reserved = new Set(toolNames(server));
	const registered = new Map<string, string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let links = debugMcp.linkCount();
	let retries = 0;

	/** Which tabs serve each tool: a call that names no tab goes to the one that does (an app's tools, in a preview,
	 *  alongside its editor tab). */
	const servedBy = new Map<string, string[]>();

	async function refresh(): Promise<void> {
		const specs = new Map<string, PageToolSpec>();
		// Built on the side and swapped in at once (synchronously): a call during a refresh sees the last complete picture.
		const serving = new Map<string, string[]>();
		const tabs = await debugMcp.tabs(1000).catch(() => []);
		// A linked tab that didn't answer discovery, or whose manifest didn't come: read again shortly.
		let missed = tabs.length < debugMcp.linkCount();

		for (const { tab } of tabs) {
			const answer = await debugMcp.rpc.request(PAGE_TOOLS + "." + tab, undefined, { "timeoutMs": 2000, "waitForResponderMs": 300 }).catch(() => undefined);
			const served = (answer ?? []) as PageToolSpec[];

			missed ||= answer === undefined;

			for (const spec of Array.isArray(served)
				? served
				: []) {
				if (typeof spec?.name === "string" && PAGE_TOOL_NAME.test(spec.name) && !reserved.has(spec.name)) {
					if (!specs.has(spec.name)) {
						specs.set(spec.name, spec);
					}

					serving.set(spec.name, [
						...serving.get(spec.name) ?? [],
						tab
					]);
				}
			}
		}

		if (missed && retries < RETRIES) {
			retries += 1;
			schedule(RETRY_MS);
		} else if (!missed) {
			retries = 0;
		}

		// A read that missed a tab can't tell its tools from gone ones: it keeps what was there, and adds what it read. Only
		// a complete read takes away a tool no tab serves any more.
		if (missed) {
			for (const [name, tabs] of serving) {
				servedBy.set(name, [
					...new Set([
						...servedBy.get(name) ?? [],
						...tabs
					])
				]);
			}
		} else {
			servedBy.clear();

			for (const [name, tabs] of serving) {
				servedBy.set(name, tabs);
			}

			for (const name of [
				...registered.keys()
			]) {
				if (!specs.has(name)) {
					removeTool(server, name);
					registered.delete(name);
				}
			}
		}

		for (const [name, spec] of specs) {
			const key = JSON.stringify(spec);

			if (registered.get(name) === key) {
				continue;
			}

			registered.set(name, key);
			updateTool(server, defineTool({
				"name": name,
				"config": {
					"title": name,
					"description": `${String(spec.description)} (Served by a connected page; pass \`tab\` when several serve it.)`,
					"inputSchema": {
						...shapeOf(spec.inputSchema ?? {}),
						"tab": z.string().optional().describe("The tab serving this tool (from tabs_list). Omit for the editor tab, or when only one tab serves it.")
					},
					"yieldMs": spec.yieldMs
				},
				"handler": async (args, { signal, progress }) => {
					const { tab, "_approved": _, ...rest } = (args ?? {}) as Record<string, unknown> & { "tab"?: string };
					const tabs = servedBy.get(name) ?? [];
					// The call's own timeout, else the tool's, else ours — and a moment more, so a tool that times out its own
					// work says so itself.
					const timeoutMs = (typeof rest["timeoutMs"] === "number"
						? rest["timeoutMs"]
						: spec.timeoutMs ?? CALL_MS) + GRACE_MS;

					const serving = tab ?? (tabs.length === 1
						? tabs[0]
						: undefined);

					const id = crypto.randomUUID();
					const answered = (result: ToolResult): ToolResult => {
						debugMcp.exchanges.answer(id, result);

						return result;
					};

					const failed = (error: unknown): ToolResult => fail(error instanceof Error
						? error.message
						: String(error));
					let target: string;

					try {
						target = await resolveTab(debugMcp, serving);
					} catch (error) {
						return failed(error);
					}

					// (an app in a preview is linked through its editor tab, whose inspector shows its calls)
					const call = {
						"id": id,
						"tool": name,
						"args": rest,
						"tab": debugMcp.tabOf(debugMcp.linkOf(target) ?? "") ?? target
					};

					debugMcp.exchanges.ask(call);

					const held = await chosen(debugMcp, {
						...call,
						...spec.steps === true
							? { "steps": true }
							: {}
					}, signal);

					if (held !== undefined) {
						debugMcp.exchanges.choose(id, held.choice);

						if (held.why !== undefined) {
							return answered(fail(held.why));
						}
					}

					let times = 0;
					const going = (said: unknown): void => {
						times += 1;
						progress(times, undefined, typeof said === "string"
							? said
							: JSON.stringify(said));
					};

					try {
						// (a call being stepped takes as long as the person does)
						const answer = await (held?.choice === "stepped"
							? callTab(debugMcp, PAGE_TOOL_STEP + "." + name, target, rest, Infinity, signal, going)
							: callTab(debugMcp, PAGE_TOOL + "." + name, target, rest, timeoutMs, signal, going));

						// A tool written with util/mcp (the editor's) answers with its own ToolResult; any other answer is the value. A
						// run's question in it is put to BERNARD and JUDICIAL, and JUDICIAL's answer is given as debug_decide gives one.
						return answered(await judged(isToolResult(answer)
							? answer
							: await ok(answer), name, async (choice, session) => callTab(debugMcp, PAGE_TOOL + ".debug_decide", target, { "choice": choice, "session": session }, CALL_MS)));
					} catch (error) {
						return answered(failed(error));
					}
				}
			}));
		}
	}

	function schedule(delay = REFRESH_MS): void {
		clearTimeout(timer);
		timer = setTimeout(() => { void refresh(); }, delay);
		timer.unref?.();
	}

	// A new reason to read starts a fresh run of retries.
	const unsubscribe = debugMcp.hub.subscribe(PAGE_TOOLS_CHANGED, () => {
		retries = 0;
		schedule();
	});
	// Tabs coming or going. Only a change in how many are linked: discovering tabs itself changes subscriptions (and so
	// the topology), so reacting to every topology event would loop.
	const untap = debugMcp.hub.tap((event) => {
		if (event.type === "topology" && debugMcp.linkCount() !== links) {
			links = debugMcp.linkCount();
			retries = 0;
			schedule();
		}
	});

	schedule();

	return {
		"refresh": refresh,
		"dispose": () => {
			unsubscribe();
			untap();
			clearTimeout(timer);
		}
	};
}
