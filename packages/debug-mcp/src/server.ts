/**
 * The debug-mcp as a hub-tree node. It runs a WebSocket server; every page that links in (its rootHub over a
 * `websocketTransport`) becomes a child in the tree, so the debug-mcp is just another hub — the war2 central-hub
 * analog — that happens to live in Node. A single collector leaf subscribes to the reserved `$sys.log.>`
 * observability namespace and files every record into the store. Because routing is interest-based, the pages
 * forward their span/log traffic here precisely because this collector subscribed to it, and nothing else.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentCalls, AgentToolCall } from "./agent";
import type { ToolResult } from "@brianjenkins94/util/mcp/tool";
import type { AgentAsks } from "./agent-asks";
import type { Looking, PersonAsks } from "./person-asks";
import type { Exchanges } from "./exchanges";
import type { Hub, RpcClient } from "@brianjenkins94/hub";
import type { WebSocket } from "ws";

import type { GoneTab } from "./gone";
import type { ReaderOptions } from "./reader";
import type { HubLogRecord } from "./store";
import { createHub, createRpcClient, serve, websocketTransport } from "@brianjenkins94/hub";
// From source (not a package dependency): what it needs of observability needs nothing but hub.
import type { ArchReport } from "../../observability/src/arch";
import { LOG_BACKLOG, LOG_SUBJECT, tagBySubject } from "../../observability/src/log-subject";
import { ARCH_SUBJECT, requestArchSync } from "../../observability/src/arch";
import { ArchitectureStore } from "../../observability/src/arch-store";
import { METRICS_SUBJECT, MetricsHistory } from "../../observability/src/metrics";
import type { TabInfo } from "../../observability/src/tabs";
import { discoverTabs, markOutdated, TAB_HERE, TAB_LEAVING } from "../../observability/src/tabs";

import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { AGENT_SOURCE, agentCalls } from "./agent";
import { agentAsks } from "./agent-asks";
import { withFindings } from "./agent-audit";
import { exchangesOn } from "./exchanges";
import { INSPECTOR_PATH } from "./hold";
import { otlpReceiver } from "./otlp";
import { cdpMemory } from "./cdp-memory";
import { callTab } from "./forward";
import { sayGone } from "./gone";
import { personAsks } from "./person-asks";
import { sessionReader } from "./reader";
import { EDITORS, LOOPBACK, mcpSessions } from "./sessions";
import { RecordStore } from "./store";

// (the editor answers from what it has: one that takes longer is busy, and the question goes without)
const LOOKING_MS = 1500;

/** Origins allowed to connect. Loopback (any port) for local dev, plus where the editor is deployed — so the
 *  PUBLIC site can still reach a debug-mcp on YOUR machine over `ws://localhost` (loopback is exempt from
 *  mixed-content blocking). The check matters: without it any site you visit could open your debug-mcp and read
 *  your logs, or call the page tools (which include in-page `eval`). Extra origins via `origins`. A connection
 *  with NO Origin header (a non-browser client — tests, the MCP bridge) is allowed; but the literal string
 *  `"null"` — the opaque origin a SANDBOXED iframe or a `file://` page sends — is NOT, since that's a browser
 *  context we can't attribute and must not hand eval to. */
function originAllowed(origin: string | undefined, extra: string[]): boolean {
	if (origin === undefined) {
		return true;
	}

	try {
		const { hostname, protocol } = new URL(origin);

		if ((hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") && (protocol === "http:" || protocol === "https:")) {
			return true;
		}
	} catch { /* malformed origin — fall through to the allowlist */ }

	return [...EDITORS, ...extra].includes(origin);
}

export interface DebugMcp {
	"hub": Hub;
	// (what the tabs ask the agent, agent-asks.ts, and what the person does)
	"asks": AgentAsks["jobs"];
	// (what the person does: person-asks.ts)
	"person": PersonAsks;
	// (what inspectors link to, apart from the tabs, and the agent's calls to the tabs as they're shown there: exchanges.ts)
	"inspectors": Hub;
	"exchanges": Exchanges;
	"store": RecordStore;
	/** A tab's live architecture — its contexts' `$sys.arch` reports (see architecture_state). Per tab: each tab is its
	 *  own tree, and their hubs' ids collide (every editor tab has a `root`, every netsim tab a `referee`). */
	"archOf": (tab: string) => ArchitectureStore | undefined;
	/** A tab's metrics plane — the last five minutes of each context's `$sys.metrics` samples (see metrics_query). */
	"metricsOf": (tab: string) => MetricsHistory | undefined;
	/** The link a tab's traffic arrives on (records carry it), and back — learned as tabs answer discovery. */
	"linkOf": (tab: string) => string | undefined;
	"tabOf": (link: string) => string | undefined;
	/** A preview app's tab's scope (its window — its records are filed under it), when it named one. */
	"scopeOf": (tab: string) => string | undefined;
	/** Call tools SERVED BY A CONNECTED PAGE (the tab hosts them via `serve`); the MCP layer forwards here. */
	"rpc": RpcClient;
	/** Payload capture (opt-in — it records app data): on, every connected tab's sampled messages keep a preview of what
	 *  they carried (architecture_state's channel detail shows it); a tab that links later is told too. */
	"capture": (on: boolean) => void;
	"capturing": () => boolean;
	/** How many pages are currently linked in (for tree-state health). */
	"linkCount": () => number;
	/** The editor tabs linked in right now, each answering with its id — the page tools are served under it. */
	"tabs": (timeoutMs?: number) => Promise<TabInfo[]>;
	/** The DevTools endpoint memory by realm is read through now (cdp-memory.ts), or undefined while there's none. */
	"memoryVia": () => string | undefined;
	/** How a tab that was listed went, once its link closed: newest last. */
	"gone": () => GoneTab[];
	/** How tab `tab` went, if its link has closed. */
	"goneOf": (tab: string) => GoneTab | undefined;
	/** Resolves with the port once the WS server is bound and accepting connections (`port: 0` binds any free one);
	 *  rejects if it fails to bind (typically EADDRINUSE — another debug-mcp already owns the port). Await before
	 *  announcing "listening". */
	"whenListening": Promise<number>;
	/** The agent's tool calls, as spans on the `agent` source (agent.ts). */
	"agent": AgentCalls;
	/** The other agent sessions served here, relayed (sessions.ts): how many are open. */
	"sessions": () => number;
	"close": () => Promise<void>;
}

/** How many gone tabs are kept. */
const GONE_KEPT = 50;

/** A tool call the agent's client reports (`POST /agent/tool`): from a program on this machine — a hook — never a page,
 *  which would send an Origin. */
function agentReport(agent: AgentCalls, request: IncomingMessage, response: ServerResponse): void {
	if (request.method !== "POST" || request.url !== "/agent/tool" || request.headers.origin !== undefined) {
		response.writeHead(request.headers.origin === undefined ? 404 : 403).end();

		return;
	}

	let body = "";

	request.setEncoding("utf8");
	request.on("data", (chunk: string) => {
		body += chunk;

		if (body.length > 65_536) {
			request.destroy();
		}
	});
	request.on("end", () => {
		try {
			agent.report(JSON.parse(body) as AgentToolCall);
			response.writeHead(204).end();
		} catch {
			response.writeHead(400).end();
		}
	});
}

/** Start the debug-mcp WS server on `port` and return its hub, store, rpc client, and a close handle. */
/** `cdp`: the browser's DevTools endpoint to read each realm's memory through (cdp-memory.ts) — default DEBUG_MCP_CDP, else
 *  Chromium's usual port, looked for while a tab is linked; `false`, none. */
export function createDebugMcp(options: { "port": number; "max"?: number; "origins"?: string[]; "cdp"?: string | false; "usageFile"?: string; "questionsFile"?: string; "reader"?: ReaderOptions } = { "port": 7378 }): DebugMcp {
	const hub = createHub({ "id": "debug-mcp" });
	const store = new RecordStore({ "max": options.max });
	const links = new Set<WebSocket>();
	// (a hub of their own: what the agent asked and got back is said here, and whether a held call may run, and a tab, or a
	// program running in one, is to hear and answer neither)
	const inspectors = createHub({ "id": "debug-mcp-inspectors" });
	const inspecting = new Set<WebSocket>();
	const exchanges = exchangesOn(inspectors);
	const agent = agentCalls(store, () => links.size > 0, { "usageFile": options.usageFile });

	serve(hub, "agent.tools", () => withFindings(agent.usage()));
	// (another agent session's MCP, relayed: sessions.ts; else a hook's report)
	const sessions = mcpSessions(() => debugMcp);
	const reader = sessionReader(() => debugMcp.person, options.reader);
	// (any agent's own OpenTelemetry, its spans the agent's as the hook's reports are)
	const otlp = otlpReceiver(agent.file, AGENT_SOURCE);
	const http = createServer((request, response) => {
		if (!sessions.handle(request, response) && !reader(request, response) && !otlp(request, response)) {
			agentReport(agent, request, response);
		}
	});
	const server = new WebSocketServer({ "server": http });
	/** Tabs already warned about being newer than this debug-mcp. */
	const warnedOutdated = new Set<string>();
	let capturing = false;

	// Surface bind success/failure. WebSocketServer emits 'listening' once bound, or 'error' if it can't bind
	// (usually EADDRINUSE: a second debug-mcp on the same port). An 'error' event with NO listener is thrown as
	// an unhandled exception and takes the whole process down — which is exactly how a port collision killed this
	// server. Attach a listener always: reject `whenListening` on a pre-bind failure so the caller can report it
	// and exit cleanly, and merely log any post-bind socket error rather than crash.
	let markListening: (port: number) => void;
	let failListening: (error: Error) => void;
	const whenListening = new Promise<number>((resolve, reject) => { markListening = resolve; failListening = reject; });
	let bound = false;

	server.on("listening", () => {
		bound = true;
		markListening((server.address() as AddressInfo).port);
	});
	server.on("error", (error: Error) => {
		if (bound) {
			console.error("[debug-mcp] server error:", error.message);
		} else {
			failListening(error);
		}
	});
	// (only this machine's connections are kept: on every interface, so another program that holds the port on any is seen,
	// as Windows lets a socket bind loopback's address where another holds them all)
	http.on("connection", function(socket) {
		if (!LOOPBACK.has(socket.remoteAddress ?? "")) {
			socket.destroy();
		}
	});
	// (the WebSocket server re-emits the HTTP server's `listening` and `error`, which the hook's reports share the port of)
	http.listen(options.port);

	// Everything is filed by the link it arrived on — each connected tab is one — so two tabs' same-named contexts
	// stay apart. A tab's id (what the tools take) maps to its link once it answers discovery.
	// These maps outlive the link on purpose: a gone tab's records stay in the store, reachable by its id. (They grow
	// by one entry per tab ever connected — as the store's records do, which `max` bounds instead.)
	const tabByLink = new Map<string, string>();
	const archByLink = new Map<string, ArchitectureStore>();
	const metricsByLink = new Map<string, MetricsHistory>();

	// An app in one of a tab's previews answers too, over the same link: it maps to the link (its logs and architecture
	// are part of its editor tab's), but the link keeps its editor tab's name.
	const previewTabs = new Map<string, string>();
	/** A preview app's tab → the scope the editor files its records under (its window: TabInfo.scope). */
	const previewScopes = new Map<string, string>();

	// Who a link's tab is, as it last answered (for how it went: GoneTab), and which tabs said they're going (TAB_LEAVING
	// — by tab, not link: an app in a preview says so too, over its editor tab's link).
	const infoByLink = new Map<string, TabInfo>();
	const leavingTabs = new Set<string>();
	const gone: GoneTab[] = [];
	const openLinks = new Set<string>();
	/** A link's metrics plane, made as its first sample arrives. */
	const metricsFor = (link: string): MetricsHistory => {
		let metrics = metricsByLink.get(link);

		if (metrics === undefined) {
			metrics = new MetricsHistory();
			metricsByLink.set(link, metrics);
		}

		return metrics;
	};

	/** A tab's latest link (a tab that reconnects — debug-mcp restarted — arrives on a new one). */
	const linkOf = (tab: string): string | undefined => [...tabByLink].reverse().find(([, candidate]) => candidate === tab)?.[0] ?? previewTabs.get(tab);

	hub.subscribe(TAB_HERE, (data, _envelope, origin) => {
		const { tab, preview, scope } = (data ?? {}) as { "tab"?: unknown; "preview"?: unknown; "scope"?: unknown };

		if (origin.link !== undefined && typeof tab === "string") {
			if (preview === true) {
				previewTabs.set(tab, origin.link.id);

				if (typeof scope === "string") {
					previewScopes.set(tab, scope);
				}
			} else {
				tabByLink.set(origin.link.id, tab);
				infoByLink.set(origin.link.id, data as TabInfo);
				// (here, on this link: whatever it said as an earlier page went is that page's)
				leavingTabs.delete(tab);
			}
		}
	});
	hub.subscribe(TAB_LEAVING, (data) => {
		const { tab } = (data ?? {}) as { "tab"?: unknown };

		if (typeof tab === "string") {
			leavingTabs.add(tab);
		}
	});

	// The collector leaf. Its interest in `$sys.log.>` is what pulls each context's records across the links.
	// Tagged with the source its subject names, not the one the record claims.
	hub.subscribe(LOG_SUBJECT + ".>", (data, envelope, origin) => { store.add(tagBySubject(data as HubLogRecord, envelope.subject), origin.link?.id); });
	// And what each page logged before this link could carry it (observability's logBacklog).
	hub.subscribe(LOG_BACKLOG, (data, _envelope, origin) => {
		for (const record of Array.isArray(data) ? data as HubLogRecord[] : []) {
			store.add(record, origin.link?.id);
		}
	});

	// The architecture collector: every context reports its hub topology/traffic + probed channels on $sys.arch.
	hub.subscribe(ARCH_SUBJECT + ".>", (data, envelope, origin) => {
		if (origin.link === undefined || envelope.subject === ARCH_SUBJECT + ".sync") {
			return;
		}

		let arch = archByLink.get(origin.link.id);

		if (arch === undefined) {
			arch = new ArchitectureStore();
			archByLink.set(origin.link.id, arch);
		}

		// While capturing, a reporter that's new to us (a worker just started) is told too.
		if (capturing && !arch.reporters.has((data as ArchReport).reporter)) {
			requestArchSync(hub, { "capture": true });
		}

		arch.apply(data as ArchReport);
	});

	// The metrics collector: every context's gauges, sampled once a second on $sys.metrics (observability's metrics.ts).
	hub.subscribe(METRICS_SUBJECT + ".>", (data, _envelope, origin) => {
		if (origin.link === undefined) {
			return;
		}

		metricsFor(origin.link.id).add(data);
	});

	// And each linked tab's realms' memory, read from outside where the browser has a DevTools endpoint: filed on its
	// metrics plane as the `cdp` source, beside what its gauges read (or don't: metrics_query says so).
	const memory = options.cdp === false ? undefined : cdpMemory({
		...options.cdp === undefined ? {} : { "endpoint": options.cdp },
		"linked": () => [...openLinks].flatMap((link) => {
			const info = infoByLink.get(link);

			return info === undefined ? [] : [{ "tab": info.tab, "url": info.url }];
		}),
		"file": (tab, sample) => {
			const link = linkOf(tab);

			if (link !== undefined) {
				metricsFor(link).add(sample);
			}
		},
		"say": (message) => { store.add({ "kind": "log", "level": "info", "message": message, "context": { "source": "debug-mcp" }, "time": Date.now(), "depth": 0 }); }
	});

	// Request client, created eagerly so its reply channel ($rpc.reply.debug-mcp) is advertised to every page as it
	// links in — a page-hosted tool call then never races interest. This is the relay half of "MCP server in the tab".
	const rpc = createRpcClient(hub);

	server.on("connection", (socket, request) => {
		if (sessions.serve(socket, request)) {
			return;
		}

		if (!originAllowed(request.headers.origin, options.origins ?? [])) {
			socket.close(1008, "origin not allowed");

			return;
		}

		if (request.url === INSPECTOR_PATH) {
			const uninspect = inspectors.link(websocketTransport(socket), { "transit": false });

			inspecting.add(socket);
			socket.addEventListener("close", () => {
				inspecting.delete(socket);
				uninspect();
			});

			return;
		}

		links.add(socket);

		// Listening for close BEFORE linking, so this runs first: the hub unlinks on close too (websocketTransport's
		// onClose), and whoever watches that topology change must already see the new link count.
		socket.addEventListener("close", () => {
			links.delete(socket);
			openLinks.delete(unlink.id);
			asks.left(unlink.id);

			// How its tab went, before the unlink withdraws its interest (a call waiting on it asks: forward.ts).
			const info = infoByLink.get(unlink.id);

			if (info !== undefined) {
				const went: GoneTab = { "tab": info.tab, "url": info.url, "title": info.title, "how": leavingTabs.has(info.tab) ? "left" : (info.protocol ?? 0) >= 5 ? "crashed" : "unknown", "at": Date.now() };

				leavingTabs.delete(info.tab);

				gone.push(went);
				gone.splice(0, gone.length - GONE_KEPT);
				// (filed under its link, as its own records are: logs_query from its tab finds it)
				store.add({ "kind": "log", "level": went.how === "crashed" ? "error" : "info", "message": sayGone(went), "attrs": { "tab": went.tab, "how": went.how }, "context": { "source": "debug-mcp" }, "time": went.at, "depth": 0 }, unlink.id);
			}

			unlink();

			// Its architecture goes with it (its records stay, still filed under the link, and its tab id); its metrics stay
			// too, as its records do — the last minutes of a tab that crashed are the interesting ones.
			archByLink.delete(unlink.id);
			store.dropOpenSpans(unlink.id);
		});

		// A ws socket is EventTarget-shaped (addEventListener + readyState), so websocketTransport drives it
		// unchanged — the same transport the browser end uses; it unlinks on close, so interest is withdrawn cleanly.
		// Non-transit: every connected page is its OWN tree. Joined, a request in one tab (a preview's
		// virtual.request, a capability.decide) could be answered by another tab's node worker or pod.
		const unlink = hub.link(websocketTransport(socket), { "transit": false });

		openLinks.add(unlink.id);

		// Once the page's hello is in, so is its tree's interest in the sync: ask its hubs for their full state. (Their
		// answers wait for our $sys.arch interest to reach them — a reporter holds its reports until someone listens.)
		void unlink.ready.then((ready) => {
			if (ready) {
				requestArchSync(hub, capturing ? { "capture": true } : {});
			}
		});

	});

	const asks = agentAsks(hub, (link) => tabByLink.get(link));
	const person = personAsks(async function(tab) {
		try {
			const { "content": [state] } = await callTab(debugMcp, "tool.editor_state", tab, {}, LOOKING_MS) as ToolResult;
			const { active } = JSON.parse((state as { "text": string }).text) as { "active"?: Looking };

			return active === undefined
				? undefined
				: { "path": active.path, "line": active.line, "selected": active.selected };
		} catch {
			// (no editor to ask: it's asked about nothing in particular)
			return undefined;
		}
	}, options.questionsFile);
	const debugMcp: DebugMcp = {
		"hub": hub,
		"asks": {
			"list": async () => [...await person.jobs.list(), ...await asks.jobs.list()],
			"answer": async (question, answer) => await person.jobs.answer(question, answer) || asks.jobs.answer(question, answer)
		},
		"person": person,
		"inspectors": inspectors,
		"exchanges": exchanges,
		"store": store,
		"archOf": (tab) => {
			const link = linkOf(tab);

			return link === undefined ? undefined : archByLink.get(link);
		},
		"metricsOf": (tab) => {
			const link = linkOf(tab);

			return link === undefined ? undefined : metricsByLink.get(link);
		},
		"linkOf": linkOf,
		"tabOf": (link) => tabByLink.get(link),
		"scopeOf": (tab) => previewScopes.get(tab),
		"rpc": rpc,
		"capture": (on) => {
			capturing = on;
			requestArchSync(hub, { "capture": on });
		},
		"capturing": () => capturing,
		"linkCount": () => links.size,
		// (A short grace after every link's editor tab has answered, for the apps in its previews.)
		// A page newer than this debug-mcp says so (tabs_list shows `outdated`), once on stderr too.
		"tabs": async (timeoutMs) => (await discoverTabs(hub, links.size, timeoutMs, 150)).map((tab) => {
			const marked = markOutdated(tab);

			if (marked.outdated !== undefined && !warnedOutdated.has(tab.tab)) {
				warnedOutdated.add(tab.tab);
				console.error("[debug-mcp] tab " + tab.tab + ": " + marked.outdated);
			}

			return marked;
		}),
		"memoryVia": () => memory?.via(),
		"gone": () => [...gone],
		"goneOf": (tab) => [...gone].reverse().find((went) => went.tab === tab),
		"whenListening": whenListening,
		"agent": agent,
		"sessions": sessions.count,
		"close": () => new Promise<void>((resolve) => {
			for (const socket of [...links, ...inspecting]) {
				socket.close();
			}

			sessions.close();
			void asks.close();

			agent.dispose();
			memory?.close();
			server.close(() => {
				http.close(() => { void person.close().finally(resolve); });
				http.closeAllConnections();
			});
		})
	};

	return debugMcp;
}
