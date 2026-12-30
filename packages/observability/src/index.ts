/**
 * @brianjenkins94/observability — the observability plane: `@brianjenkins94/util/logger` spans/records carried
 * over `@brianjenkins94/hub`.
 *
 * Every context (a page, an iframe, a worker, a service worker, a Node process) logs through a source-scoped
 * `logger({ source })` and opens timed SPANS for its operations. A sink appended to that context's shared `sinks`
 * publishes each structured `LogRecord` onto its hub on `$sys.log.<source>`. Because hubs federate, those records
 * flow up to whatever root hub is present, where a single COLLECTOR leaf renders the merged, span-nested,
 * duration-carrying stream — so the whole tree's activity is watchable from one place, and a context stays
 * debuggable standalone (its own console sink is kept). This is the WireTap / Control-Bus pattern: telemetry
 * rides its own reserved `$sys.>` namespace, separate from application traffic.
 *
 * This is the reusable middle layer between `@brianjenkins94/hub` (transport/routing) and a sink such as
 * `@brianjenkins94/debug-mcp` (a Node collector + MCP): the editor wires these three together, and a game or any
 * other host wires them the same way — no host imports another's internals.
 *
 * `LogRecord` carries `span/spanId/parentSpanId/traceId/depth/durationMs` as W3C-shaped ids, so spans survive the
 * trip intact and stitch across contexts; the collector tags each by `context.source`.
 */
import type { Hub, RpcTracer } from "@brianjenkins94/hub";
import type { Logger, LogRecord, Span } from "@brianjenkins94/util/logger";
import type { ArchReporter } from "./arch";
import type { NetworkProbeOptions } from "./arch-probes";

import type { PageTool, PageToolSet } from "./page-tools";
import type { TabInfo } from "./tabs";
import { portTransport, websocketTransport } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { logger, renderRecord, sinks } from "@brianjenkins94/util/logger";
import { createArchReporter } from "./arch";
import { installNetworkProbes, installWindowMessageProbe, installWorkerProbe } from "./arch-probes";
import { LOG_BACKLOG, LOG_SUBJECT, tagBySubject } from "./log-subject";
import { PAGE_TOOLS_CHANGED, servePageToolSet } from "./page-tools";
import { OBSERVABILITY_PROTOCOL, TAB_DISCOVER, TAB_HERE, TAB_LEAVING } from "./tabs";

/**
 * Set (on `globalThis`) while a record that rides the hub is being echoed to the console, by the context's own console
 * sink (util's logger prints each record, so the context stays debuggable standalone) or by a collector (consoleCollector). A tap that captures console
 * calls (the editor's preview tap) skips what's printed under it: that record reaches the collector through the hub
 * already, structured — captured again, it would arrive twice. A registered symbol, so a tap names it without
 * importing this: `Symbol.for("@brianjenkins94/observability.consoleEcho")`.
 */
const CONSOLE_ECHO = Symbol.for("@brianjenkins94/observability.consoleEcho");

function echoing(): boolean {
	return (globalThis as Record<symbol, unknown>)[CONSOLE_ECHO] === true;
}

function asEcho(print: () => void): void {
	const scope = globalThis as Record<symbol, unknown>;

	scope[CONSOLE_ECHO] = true;

	try {
		print();
	} finally {
		scope[CONSOLE_ECHO] = false;
	}
}

/** The console sinks already marked (see CONSOLE_ECHO). */
const echoes = new WeakSet<object>();

/** Mark what every sink but the relays prints as an echo of a relayed record (see CONSOLE_ECHO). */
function markConsoleEchoes(relays: WeakSet<object>): void {
	for (const [index, sink] of sinks.entries()) {
		if (relays.has(sink) || echoes.has(sink)) {
			continue;
		}

		const echo = (record: LogRecord): void => {
			asEcho(() => { sink(record); });
		};

		echoes.add(echo);
		sinks[index] = echo;
	}
}

/** The relays' own sinks (they publish; they don't print). */
const relaySinks = new WeakSet<object>();

/**
 * Source side: return a source-scoped logger (open spans off it — `const span = log.span("cdn")`) whose every
 * record is published onto `hub`. Keeps the context's own console sink, so it's still debuggable standalone.
 *
 * Records logged while nobody listens yet — a worker logging as it starts, before its link's interest has arrived —
 * are held (the newest `max`), and sent, in order, as soon as someone does: a hub forwards only what it knows is
 * wanted, so they'd otherwise be gone. What the console sink prints of them is marked an echo (CONSOLE_ECHO).
 */
export function relayLoggerToHub(hub: Hub, source: string, { max = 1000 } = {}): Logger {
	// (each record under its own logger's source, `logger({ source })`, and the relay's for one with none)
	const subjectOf = (record: LogRecord): string => LOG_SUBJECT + "." + (typeof record.context?.["source"] === "string"
		? record.context["source"]
		: source);
	const held: LogRecord[] = [];
	let untap: (() => void) | undefined;
	const publish = (record: LogRecord): void => {
		// Telemetry must never break the context it observes.
		try {
			hub.publish(subjectOf(record), record);
		} catch { /* a clone failure — the local console sink still has it */ }
	};

	const flush = (): void => {
		if (held.length > 0 && hub.interested(subjectOf(held[0]))) {
			untap?.();
			untap = undefined;

			for (const record of held.splice(0)) {
				publish(record);
			}
		}
	};

	const relay = (record: LogRecord): void => {
		if (held.length === 0 && hub.interested(subjectOf(record))) {
			publish(record);

			return;
		}

		held.push(record);

		if (held.length > max) {
			held.shift();
		}

		// Interest arriving is a topology change. (Not from inside the tap: a tap mustn't publish synchronously.)
		untap ??= hub.tap((event) => {
			if (event.type === "topology") {
				queueMicrotask(flush);
			}
		});
	};

	relaySinks.add(relay);
	sinks.push(relay);
	// Its records ride the hub now: what the console sink prints of them is an echo (CONSOLE_ECHO).
	markConsoleEchoes(relaySinks);

	const log = logger({ "source": source });

	hub.rpcTracer = rpcTracer(log);

	return log;
}

/** Each request this context makes or serves, a span (`request`: its name): a call's carries its trace context to the
 *  hub that serves it, whose span continues the trace — so a hub request is one trace across its contexts. */
function rpcTracer(log: Logger): RpcTracer {
	const ender = (span: Span) => (error?: string): void => {
		if (error !== undefined) {
			span.error("request failed", {
				"message": error.slice(0, 200)
			});
		}

		span.end();
	};

	return {
		"call": (name) => {
			const span = log.span("observability.call", { "request": name });

			return {
				"traceContext": { "traceId": span.traceId, "parentSpanId": span.id },
				"end": ender(span)
			};
		},
		"serve": (name, remote, from) => {
			const attrs = {
				"request": name,
				...from === undefined
					? {}
					: { "from": from }
			};

			return {
				"end": ender(remote === undefined
					? log.span("observability.serve", attrs)
					: log.continueSpan(remote, "observability.serve", attrs))
			};
		}
	};
}

/**
 * Hold a root's records for a collector that isn't linked yet (debug-mcp, before its socket opens and its interest
 * arrives), then send them to it as one backlog (`LOG_BACKLOG`) — so it sees startup too.
 *
 * No record is both sent live and in the backlog: a record published once the collector's interest is known went
 * out live, so the first one to see that interest flushes the backlog instead of joining it (the collector's
 * `$sys.log.>` and `LOG_BACKLOG` interest arrive together, in its hello). Holds at most `max` (the newest).
 */
export function logBacklog(hub: Hub, { max = 1000 } = {}): { "flushWhenReady": (timeoutMs?: number) => Promise<void>; "rearm": () => void; "dispose": () => void } {
	let held: LogRecord[] | undefined = [];

	const flush = (): void => {
		const records = held ?? [];

		held = undefined;

		if (records.length > 0) {
			hub.publish(LOG_BACKLOG, records);
		}
	};

	const unsubscribe = hub.subscribe(LOG_SUBJECT + ".>", (data) => {
		if (held === undefined) {
			return;
		}

		if (hub.interested(LOG_BACKLOG)) {
			flush();

			return;
		}

		held.push(data as LogRecord);

		if (held.length > max) {
			held.shift();
		}
	});

	return {
		/** A collector is linking: send the backlog once it can receive it (or give up after `timeoutMs`). */
		"flushWhenReady": async (timeoutMs = 5000) => {
			if (held !== undefined && await hub.whenInterested(LOG_BACKLOG, timeoutMs)) {
				flush();
			}
		},
		/** The collector went away: hold records again, for the next one. */
		"rearm": () => {
			held ??= [];
		},
		"dispose": unsubscribe
	};
}

/** Root side: subscribe to every context's records on `$sys.log.>` and hand each to `onRecord` — tagged with the source
 *  its subject names, not whatever source the record claims (tagBySubject). */
export function installHubCollector(hub: Hub, onRecord: (record: LogRecord) => void): () => void {
	return hub.subscribe(LOG_SUBJECT + ".>", (data, envelope) => { onRecord(tagBySubject(data as LogRecord, envelope.subject)); });
}

/** A console renderer for collected records — tagged by source, span-aware (`→ name` / `← name (Xms)`) via
 *  `renderRecord`, routed to the matching console method so levels survive in devtools. */
export function consoleCollector(record: LogRecord): void {
	const tag = typeof record.context?.["source"] === "string"
		? record.context["source"]
		: "?";
	// Records come from other realms (and their taps): one without attrs is still printed, not thrown on.
	const line = `[${tag}] ${renderRecord({ ...record, "attrs": record.attrs ?? {} })}`;
	const attrs = record.attrs !== undefined && Object.keys(record.attrs).length > 0
		? [record.attrs]
		: [];

	asEcho(function() {
		if (record.level === "error" || record.level === "fatal") {
			console.error(line, ...attrs);
		} else if (record.level === "warn") {
			console.warn(line, ...attrs);
		} else {
			console.log(line, ...attrs);
		}
	});
}

/** Render one console argument for a captured record: strings as-is, objects as compact JSON (String() fallback). */
function fmtArg(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}

	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/** Publish a raw (non-logger) record straight onto the plane — the taps use this for console/error capture that
 *  didn't originate from a structured logger, so it stays decoupled from `sinks` (no default-console-sink loop). */
function publishRecord(hub: Hub, source: string, level: LogRecord["level"], message: string, attrs: Record<string, unknown> = {}): void {
	try {
		hub.publish(`${LOG_SUBJECT}.${source}`, {
			"kind": "log",
			"level": level,
			"message": message,
			"attrs": attrs,
			"context": { "source": source },
			"time": Date.now(),
			"depth": 0
		} satisfies LogRecord);
	} catch { /* telemetry must never break the observed context */ }
}

/**
 * A rejection that only says an operation was called off: VS Code's `CancellationError` (its own global handler
 * ignores these — e.g. a debug session's in-flight requests, cancelled as it stops) or the platform's `AbortError`.
 * Someone chose to stop the work, so it isn't a fault to report.
 */
export function isCancellation(reason: unknown): boolean {
	return reason instanceof Error && ((reason.name === "Canceled" && reason.message === "Canceled") || reason.name === "AbortError");
}

/**
 * Capture the RAW failures that `relayLoggerToHub` misses — uncaught `error` + `unhandledrejection` on this
 * context's global — and publish them onto the plane as `$sys.log.<source>` records, so every boundary's crashes
 * (not just its intentional, structured logs) show up in the one collected stream. Loop-free everywhere: an error
 * event is never produced by console, and publishing never touches console.
 *
 * `captureConsole` additionally patches `console.error`/`console.warn` (for contexts WITHOUT a structured logger,
 * e.g. an app iframe — a context WITH `relayLoggerToHub` would double-log, since the logger's own console sink
 * would be re-captured). It's guarded against the collector's own writes (CONSOLE_ECHO), and calls the
 * ORIGINAL console (captured at patch time) so it never self-loops. Returns a disposer.
 */
export function tapConsoleAndErrors(hub: Hub, source: string, options: { "captureConsole"?: boolean } = {}): () => void {
	const disposers: (() => void)[] = [];
	const target = globalThis as { "addEventListener"?: (type: string, handler: (event: Event) => void) => void; "removeEventListener"?: (type: string, handler: (event: Event) => void) => void };

	if (typeof target.addEventListener === "function") {
		const onError = (event: Event): void => {
			const error = event as ErrorEvent;

			publishRecord(hub, source, "error", error.message || "uncaught error", {
				"src": error.filename,
				"line": error.lineno,
				"col": error.colno,
				"stack": error.error instanceof Error
					? error.error.stack
					: undefined
			});
		};

		const onRejection = (event: Event): void => {
			const { reason } = event as PromiseRejectionEvent;

			if (isCancellation(reason)) {
				return;
			}

			publishRecord(hub, source, "error", "unhandledrejection: " + (reason instanceof Error
				? reason.message
				: String(reason)), {
				"stack": reason instanceof Error
					? reason.stack
					: undefined
			});
		};

		target.addEventListener("error", onError);
		target.addEventListener("unhandledrejection", onRejection);
		disposers.push(() => {
			target.removeEventListener?.("error", onError);
			target.removeEventListener?.("unhandledrejection", onRejection);
		});
	}

	if (options.captureConsole === true) {
		const bay = console as unknown as Record<string, (...args: unknown[]) => void>;
		// Hoisted out of the level loop so the wrapper closure isn't declared inside a loop (no-loop-func).
		const patch = (method: string, level: LogRecord["level"]): void => {
			const original = typeof bay[method] === "function"
				? bay[method].bind(console)
				: (): void => undefined;

			bay[method] = (...args: unknown[]): void => {
				if (!echoing()) {
					publishRecord(hub, source, level, args.map(fmtArg).join(" "));
				}

				original(...args);
			};

			disposers.push(() => { bay[method] = original; });
		};

		patch("error", "error");
		patch("warn", "warn");
	}

	return () => {
		for (const dispose of disposers) {
			dispose();
		}
	};
}

/**
 * Link the controlling service worker's hub to `rootHub` over a DEDICATED MessagePort (its own observability
 * channel, distinct from any application data port). Re-links on `controllerchange` (the SW is idle-restarted by
 * the browser), tearing down the stale link first. No-op where service workers are unavailable.
 */
export function linkServiceWorkerHub(rootHub: Hub): void {
	if (navigator.serviceWorker === undefined) {
		return;
	}

	let unlink: (() => void) | undefined;

	const wire = (): void => {
		const { controller } = navigator.serviceWorker;

		if (controller === null) {
			return;
		}

		unlink?.();

		const channel = new MessageChannel();

		controller.postMessage({ "type": "hub", "port": channel.port2 }, [channel.port2]);
		unlink = rootHub.link(portTransport(channel.port1));
	};

	wire();
	navigator.serviceWorker.addEventListener("controllerchange", wire);
	// A restarted service worker (the browser stops idle ones) is a fresh global with an unlinked hub: it asks.
	navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
		if ((event.data as { "type"?: string } | null)?.type === "sw-needs-hub") {
			wire();
		}
	});
}

/** This page or the nearest it's framed in that `asks` is so of, as far out as they're of this site. */
function hereOrAround(asks: (page: Window) => boolean): Window | undefined {
	try {
		for (let page: Window = window; ; page = page.parent) {
			if (asks(page)) {
				return page;
			}

			if (page.parent === page) {
				return undefined;
			}
		}
	} catch {
		return undefined; // a page of another site around it, or storage denied (a sandboxed frame): then it isn't
	}
}

/** Whether the person asked for the debug-mcp link: `?debug` in the address, or `localStorage.debug`, of this page or of
 *  the editor whose preview it's in. */
export const debugAsked = (): boolean => hereOrAround((page) => new URLSearchParams(page.location.search).has("debug") || page.localStorage.getItem("debug") !== null) !== undefined;

/** The page of the editor's preview window this one is in, itself or one it's framed in. */
const previewed = (): Window | undefined => hereOrAround((page) => editorTap(page) !== undefined);

/** Whether this page is in an editor's preview window: the window's page joins the editor (linkPreviewHost), and a hub
 *  linked to that page's reaches debug-mcp through it. */
export const inPreview = (): boolean => previewed() !== undefined;

/**
 * Is the debug-mcp link enabled for this page? Always on localhost; on any other origin (e.g. the DEPLOYED Pages
 * site) only when the developer opts in with `?debug` or `localStorage.debug`. So the deployed site can talk to
 * a debug-mcp on YOUR machine when you ask, and a random visitor's tab never probes their localhost or serves tools.
 */
function debugEnabled(): boolean {
	if (typeof location === "undefined") {
		return false; // not a page (Node): nothing to link from
	}

	const host = location.hostname;

	// As debug-mcp's origin check has it (an IPv6 hostname keeps its brackets).
	if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
		return true;
	}

	return debugAsked();
}

/** JSON-safe a page_eval result: the reply crosses a WebSocket (JSON), so functions/DOM nodes/undefined can't ride
 *  raw. undefined→null, functions→a label, objects→a JSON round-trip (or their String() if that fails). */
function jsonSafe(value: unknown): unknown {
	if (value === undefined) {
		return null;
	}

	if (typeof value === "function") {
		return "ƒ " + ((value as { "name"?: string }).name ?? "");
	}

	if (typeof value === "object" && value !== null) {
		try {
			return JSON.parse(JSON.stringify(value));
		} catch {
			return String(value);
		}
	}

	return value;
}

/** Answer tab discovery (tabs.ts) on `hub` as tab `tab`. Returns an unsubscribe. */
function answerTabDiscovery(hub: Hub, tab: string): () => void {
	const unsubscribe = hub.subscribe(TAB_DISCOVER, (data) => {
		hub.publish(TAB_HERE, {
			"query": (data as { "query"?: string } | undefined)?.query,
			...describeTab(tab)
		});
	});
	// And its last word as it goes (TAB_LEAVING): sent as it goes, from this realm (the one linking debug-mcp, with the
	// page tools), so the link carries it before it closes. A relay that sees a link drop without it calls it a crash.
	const leaving = (): void => { hub.publish(TAB_LEAVING, { "tab": tab }); };

	globalThis.addEventListener?.("pagehide", leaving);

	return () => {
		unsubscribe();
		globalThis.removeEventListener?.("pagehide", leaving);
	};
}

function describeTab(tab: string): TabInfo {
	const info: TabInfo = {
		"tab": tab,
		"url": location.href,
		"title": document.title,
		"visible": document.visibilityState === "visible",
		"focused": document.hasFocus(),
		"protocol": OBSERVABILITY_PROTOCOL
	};

	// An app in an editor preview is its own page, inside the editor's tab: describe it, not the editor around it —
	// and say which preview window it is (its page tap knows), the scope the editor files its records under, so a relay
	// can tell its records from the editor's.
	const page = previewed();

	if (page !== undefined) {
		return {
			...info,
			"url": page.location.href,
			"title": page.document.title || info.title,
			"focused": page.document.hasFocus(),
			...page === window
				? {}
				: { "frame": location.href },
			"preview": true,
			"scope": editorTap(page)?.window
		};
	}

	try {
		// A hub in a frame describes the tab it's in: the top window's address, title and focus.
		const { top } = window;

		if (top !== null && top !== window) {
			info.frame = location.href;
			info.url = top.location.href;
			info.title = top.document.title || info.title;
			info.focused = top.document.hasFocus();
		}
	} catch { /* a cross-origin top — keep this frame's own */ }

	return info;
}

/** What the editor's page tap offers in a preview window's top frame (its `page-tap.ts`): the window's id, and a port the
 *  app's own hub joins the editor through. */
interface EditorTap {
	"window": string;
	"connect": () => MessagePort;
}

function editorTap(page: unknown = globalThis): EditorTap | undefined {
	return (page as { "__editorTap"?: EditorTap }).__editorTap;
}

/**
 * In an editor preview, link `hub`, the app page's root hub, to the editor through the window's page tap: the app's
 * logs, spans, metrics and page tools reach the editor's log and its debug-mcp, under the window's scope. Nothing
 * else crosses. Returns the unlink, or undefined when this page isn't a preview window's (then link debug-mcp itself:
 * `linkPreviewHost(hub) ?? linkDebugMcp(hub)`).
 */
export function linkPreviewHost(hub: Hub): (() => void) | undefined {
	const tap = editorTap();

	if (tap === undefined) {
		return undefined;
	}

	// What the app logs as it starts, before this link is up, is held and sent once the editor can hear it.
	const backlog = logBacklog(hub);
	const link = hub.link(portTransport(tap.connect()));

	void backlog.flushWhenReady();
	announceWhenReady(hub, link);

	return link;
}

/** Once `link` is up, tell whoever's across it to (re-)read this page's tools: announcing them when they were first
 *  served happened before this link could carry it (a one-off publish before a link's interest has arrived goes
 *  nowhere), so a relay linking later would otherwise never learn them. */
function announceWhenReady(hub: Hub, link: () => void): void {
	void (link as { "ready"?: Promise<boolean> }).ready?.then((ready) => {
		if (ready) {
			hub.publish(PAGE_TOOLS_CHANGED, {});
		}
	});
}

export interface PageToolsOptions {
	/** This tab's id (default: minted here). Every tool is served as `tool.<name>.<tab>`, so a relay linked to several
	 *  tabs at once addresses one (see tabs.ts for how it learns the ids). */
	"tab"?: string;
	/** Tools this page defines (see page-tools.ts), beside the built-in `page_eval` and `page_query`: debug-mcp registers
	 *  each as a real MCP tool while this tab is connected, and forwards calls here. A tool that reaches a service deep
	 *  in this tab's own tree (a worker's dev server, the debugger) requests it from this hub. */
	"tools"?: PageTool[];
	/** Handed the tab's set once it's served, for what adds tools to it later. */
	"served"?: (set: PageToolSet) => void;
}

/** Where a page tool runs: this page (no `window`), the tab's top-level window (`"top"` — a page framed by another, as
 *  an editor's shell frames it), or the frame in the tab named `window` (an editor's preview window is named by its id,
 *  `preview:5173~2`) — at any depth, inside shadow roots too, same-origin (a cross-origin frame can't be reached). */
function frameWindow(named: unknown): Window {
	if (named === undefined || named === "") {
		return window;
	}

	const top = window.top ?? window;

	if (named === "top") {
		return top;
	}

	const wanted = String(named);
	// By tag, not `instanceof`: another frame's elements are its own realm's HTMLIFrameElement, not this one's.
	const frames = (root: Document | ShadowRoot): HTMLIFrameElement[] => [
		...root.querySelectorAll("*")
	].flatMap((element) => [
		...element.tagName === "IFRAME"
			? [element as HTMLIFrameElement]
			: [],
		...element.shadowRoot === null
			? []
			: frames(element.shadowRoot)
	]);
	const find = (win: Window): Window | undefined => {
		let doc: Document;

		try {
			doc = win.document;
		} catch {
			return undefined; // cross-origin
		}

		for (const element of frames(doc)) {
			const child = element.contentWindow;

			if (child === null) {
				continue;
			}

			try {
				if (element.name === wanted || child.name === wanted) {
					return child;
				}
			} catch {
				continue; // cross-origin
			}

			const found = find(child);

			if (found !== undefined) {
				return found;
			}
		}

		return undefined;
	};

	const found = find(top);

	if (found === undefined) {
		throw new Error(`no frame in this tab named "${wanted}"`);
	}

	return found;
}

/** The `window` argument page_eval and page_query take. */
const WINDOW_ARGUMENT = { "type": "string", "description": "Where to run it: this page (omitted); \"top\", the tab's top-level window (a page framed by another — an editor's shell); or the same-origin frame in the tab by its name — an editor's preview window by its id (preview:5173~2, from previews_list)." };

/** The tools every page serves: evaluate an expression in it, and query its DOM. */
function builtinPageTools(): PageTool[] {
	return [
		{
			"name": "page_eval",
			"description": "Evaluate a JavaScript expression IN THE LIVE page and return its result (JSON-serialized). A Promise result is awaited. Answers questions the log stream can't — current URL/title, element counts, localStorage, live app state.",
			"inputSchema": {
				"type": "object",
				"properties": {
					"expression": { "type": "string", "description": "A JS expression, e.g. `document.title` or `document.querySelectorAll('.monaco-editor').length`. May evaluate to a Promise (e.g. an async IIFE), which is awaited." },
					"timeoutMs": { "type": "number", "description": "How long to wait for the result, including an awaited Promise (default 5000)." },
					"window": WINDOW_ARGUMENT
				},
				"required": ["expression"]
			},
			"timeoutMs": 5000,
			"handler": async (args) => {
			// page_eval's whole purpose is to evaluate a caller-supplied expression in the tab: indirect eval runs it in global
			// scope, not this closure. Through `globalThis` — an `eval` alias gets inlined back into a direct eval by the
			// consumer's bundler (Rolldown's [EVAL] warning, in every app that bundles this). In another frame: that window's
			// own eval, so the expression runs in its global scope.
				const indirectEval = (frameWindow(args["window"]) as unknown as typeof globalThis).eval;

			// Await a thenable result: a Promise JSON-serializes to `{}`, which would hide every async answer.
				return jsonSafe(await indirectEval(String(args["expression"])));
			}
		},
		{
			"name": "page_query",
			"description": "Run a CSS selector in the LIVE page and return the match count plus a sample of each match's trimmed text.",
			"inputSchema": {
				"type": "object",
				"properties": {
					"selector": { "type": "string", "description": "A CSS selector, e.g. '.monaco-editor' or '[role=tab]'." },
					"limit": { "type": "number", "description": "Max sample entries to return (default 10)." },
					"window": WINDOW_ARGUMENT
				},
				"required": ["selector"]
			},
			"timeoutMs": 5000,
			"handler": (args) => {
				const nodes = Array.from(frameWindow(args["window"]).document.querySelectorAll(String(args["selector"])));
				const limit = typeof args["limit"] === "number"
					? args["limit"]
					: 10;

				return {
					"count": nodes.length,
					"sample": nodes.slice(0, limit).map((node) => (node.textContent ?? "").trim().slice(0, 120))
				};
			}
		}
	];
}

/**
 * Host live MCP tools IN THIS TAB. When the debug-mcp link is enabled (see `debugEnabled`), serve this page's tools —
 * the built-in `page_eval` (evaluate an expression in page scope) and `page_query` (a CSS selector's count + text
 * sample), and the host's own — under this tab's id, and answer the relay's tab discovery. So an MCP client (Claude
 * Code) can query the LIVE page, not just the log stream: the tab is the de-facto MCP server; the relay is a pipe.
 * Dev-only + gated, and `eval` here is reachable only by a relay that passed its own Origin check — but it IS arbitrary
 * in-page eval, so keep it behind the opt-in. Returns the tab id, or undefined when disabled.
 */
export function servePageTools(hub: Hub, options: PageToolsOptions = {}): string | undefined {
	if (!debugEnabled()) {
		return undefined;
	}

	const tab = options.tab ?? crypto.randomUUID().slice(0, 8);

	const set = servePageToolSet(hub, tab, [
		...builtinPageTools(),
		...options.tools ?? []
	]);

	answerTabDiscovery(hub, tab);
	options.served?.(set);

	return tab;
}

/** Where debug-mcp listens unless told otherwise. */
export const DEBUG_MCP_URL = "ws://localhost:7378";

/**
 * Dev-only: link the page's rootHub to a running `@brianjenkins94/debug-mcp` over a WebSocket, so the whole tree's
 * `$sys.log.>` stream federates out to the Node collector and becomes queryable over MCP (logs_query /
 * spans_query / tree_state / logs_wait) — no screenshots. Enabled per `debugEnabled` (localhost, or `?debug`
 * on the deployed site). By default it makes ONE quiet attempt: if no debug-mcp is running the failed connect is left
 * alone (a browser prints every failed WebSocket connect, which no page can silence — so retrying is asked for:
 * `retryMs`, for a debug-mcp started after the page; `linked` hears each time it's up); once it HAS connected, a later drop reconnects with a short
 * backoff (the hub's `hello` handshake re-advertises interest on each relink). Returns a stop: no more attempts, and
 * the socket closed.
 */
export function linkDebugMcp(rootHub: Hub, url = DEBUG_MCP_URL, { retryMs, linked }: { "retryMs"?: number; "linked"?: (url: string) => void } = {}): () => void {
	if (!debugEnabled()) {
		return () => { /* never linked: nothing to stop */ };
	}

	let everConnected = false;
	let stopped = false;
	let socket: WebSocket | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let unlink: (() => void) | undefined;
	// What's logged before the socket is up (and its interest has arrived) — startup, mostly — would never reach it.
	const backlog = logBacklog(rootHub);

	const connect = (): void => {
		const ws = new WebSocket(url);

		socket = ws;
		ws.addEventListener("open", () => {
			everConnected = true;
			const link = rootHub.link(websocketTransport(ws));

			unlink = link;
			void backlog.flushWhenReady();
			announceWhenReady(rootHub, link);
			linked?.(url);
		});

		ws.addEventListener("close", () => {
			unlink?.();
			unlink = undefined;
			backlog.rearm();

			if (stopped) {
				return;
			}

			if (everConnected) {
				timer = setTimeout(connect, 2000); // debug-mcp restarted — rejoin
			} else if (retryMs !== undefined) {
				timer = setTimeout(connect, retryMs); // not up yet — asked to keep trying
			}
		});

		// Swallow the connect error so a missing debug-mcp doesn't surface as an unhandled event; `close` follows.
		ws.addEventListener("error", () => { /* handled by close */ });
	};

	connect();

	return () => {
		stopped = true;
		clearTimeout(timer);
		socket?.close();
	};
}

export interface ObserveOptions {
	/** Observe this realm's HTTP, WebSocket, IndexedDB, BroadcastChannel, Web Locks and WebRTC traffic too
	 *  (installNetworkProbes): `true`, or the probes' options. Off by default — one context per realm should (two
	 *  would count the realm's traffic twice). */
	"network"?: boolean | NetworkProbeOptions;
	/** Observe the workers this realm starts and the window messages it receives, outside the hub (installWorkerProbe,
	 *  installWindowMessageProbe): `true`, or how to name the windows that message it (`window`: a node id, e.g. the
	 *  parent page's hub id — default windowName: its frame's title, else its URL). A worker is named by its `name` option when it has one.
	 *  Off by default; one context per realm. */
	"messages"?: boolean | { "window"?: (source: Window) => string | undefined };
}

export interface Observed {
	/** This context's logger: its records ride the hub on `$sys.log.<hub id>`. */
	"log": Logger;
	/** Its architecture reporter (`$sys.arch.<hub id>`), for probes to record what the hub doesn't carry. */
	"architecture": ArchReporter;
	"dispose": () => void;
}

/**
 * Observe a context: its structured logs, its uncaught errors and its place in the hub tree (links, peers, traffic)
 * all ride its hub, up the tree to whoever collects them. One call per context — a page, a frame, a worker.
 */
export function observe(hub: Hub, { network = false, messages = false }: ObserveOptions = {}): Observed {
	const log = relayLoggerToHub(hub, hub.id);
	const untap = tapConsoleAndErrors(hub, hub.id);
	const architecture = createArchReporter(hub);

	if (network !== false) {
		installNetworkProbes(architecture, network === true
			? {}
			: network);
	}

	if (messages !== false) {
		installWorkerProbe(architecture);
		installWindowMessageProbe(architecture, messages === true
			? undefined
			: messages.window);
	}

	return {
		"log": log,
		"architecture": architecture,
		"dispose": () => {
			untap();
			architecture.dispose();
		}
	};
}

export * from "./arch";
export * from "./arch-probes";
export * from "./arch-store";
export * from "./log-subject";
export * from "./metrics";
export * from "./agent-ask";
export * from "./page-tools";
export * from "./peer-connection";
export * from "./tabs";

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, pipe } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const { "setTimeout": elapse } = await import("node:timers/promises");
	const disposals: (() => void)[] = [];

	const record = (message: string): LogRecord => ({
		"kind": "log",
		"level": "info",
		"message": message,
		"context": { "source": "page" },
		"time": Date.now(),
		"depth": 0,
		"attrs": {}
	});

	async function arrived(seen: string[], count: number): Promise<void> {
		await until(count + " records at the collector", () => seen.length >= count);
		await elapse(20);
	}

	function collector() {
		const hub = createHub({ "id": "collector" });
		const seen: string[] = [];

		hub.subscribe(LOG_SUBJECT + ".>", function(data) {
			seen.push("live " + (data as LogRecord).message);
		});
		hub.subscribe(LOG_BACKLOG, (data) => {
			for (const held of data as LogRecord[]) {
				seen.push("backlog " + held.message);
			}
		});

		return { "hub": hub, "seen": seen };
	}

	const channels: MessageChannel[] = [];

	disposals.push(function() {
		for (const { port1, port2 } of channels) {
			port1.close();
			port2.close();
		}
	});

	function linkPair(root: ReturnType<typeof createHub>, other: ReturnType<typeof createHub>): () => void {
		const channel = new MessageChannel();

		channels.push(channel);
		const unlinkRoot = root.link(portTransport(channel.port1));
		const unlinkOther = other.link(portTransport(channel.port2));

		return () => {
			unlinkRoot();
			unlinkOther();
		};
	}

	function withGlobalEvents(run: (reject: (reason: unknown) => void) => void): void {
		const target = new EventTarget();
		const global = globalThis as Record<string, unknown>;

		global["addEventListener"] = target.addEventListener.bind(target);
		global["removeEventListener"] = target.removeEventListener.bind(target);

		try {
			run(function(reason) {
				target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { "reason": reason }));
			});
		} finally {
			delete global["addEventListener"];
			delete global["removeEventListener"];
		}
	}

	function cancellation(): Error {
		const error = new Error("Canceled");

		error.name = "Canceled";

		return error;
	}

	// records logged before anyone listens are held, and sent in order once someone does
	{
		const worker = createHub({ "id": "worker" });
		const log = relayLoggerToHub(worker, "worker");

		log.info("first");
		log.info("second");

		const root = createHub({ "id": "root" });
		const records: LogRecord[] = [];
		const [up, down] = pipe();

		installHubCollector(root, function(record) {
			records.push(record);
		});
		await Promise.all([root.link(up).ready, worker.link(down).ready]);
		await until("the collector's interest at the worker", () => worker.interested("$sys.log.worker"));
		log.info("third");
		await until("the third record", () => records.some((record) => record.message === "third"));

		assert.deepEqual(records.map((record) => record.message).filter((message) => ["first", "second", "third"].includes(message)), ["first", "second", "third"]);

		// Another logger in the realm is relayed under its own source, which is what a query for it finds.
		logger({ "source": "github" }).info("signed in");
		await until("the github record", () => records.some((record) => record.message === "signed in"));
		assert.equal(records.find((record) => record.message === "signed in").context?.["source"], "github");
	}

	// what a root logged before a collector linked reaches it once, as a backlog, and the rest live
	{
		const root = createHub({ "id": "root" });
		const backlog = logBacklog(root);

		disposals.push(function() {
			backlog.dispose();
		});
		root.publish(LOG_SUBJECT + ".page", record("starting"));
		root.publish(LOG_SUBJECT + ".page", record("started"));

		const { hub, seen } = collector();

		linkPair(root, hub);
		// Logged after the link, but before the collector's interest has arrived: held too, not lost.
		root.publish(LOG_SUBJECT + ".page", record("in flight"));
		await backlog.flushWhenReady(5000);
		root.publish(LOG_SUBJECT + ".page", record("later"));
		await arrived(seen, 4);

		assert.deepEqual(seen, [
			"backlog starting",
			"backlog started",
			"backlog in flight",
			"live later"
		]);
	}

	// an unhandled rejection is published, unless it's only a cancellation
	{
		const hub = createHub({ "id": "page" });
		const seen: string[] = [];

		hub.subscribe(LOG_SUBJECT + ".>", function(data) {
			seen.push((data as LogRecord).message);
		});

		withGlobalEvents((reject) => {
			const dispose = tapConsoleAndErrors(hub, "page");

			reject(new Error("boom"));
			reject(cancellation());
			reject(new DOMException("The operation was aborted.", "AbortError"));
			dispose();
		});

		assert.deepEqual(seen, ["unhandledrejection: boom"]);
	}

	for (const dispose of disposals) {
		dispose();
	}
}
