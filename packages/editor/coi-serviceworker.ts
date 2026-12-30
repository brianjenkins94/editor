/*! coi-serviceworker — cross-origin isolation + same-origin module resolver + dev-server bridge for the editor.
 *
 * The workbench needs SharedArrayBuffer, which requires the page to be crossOriginIsolated
 * (Cross-Origin-Opener-Policy: same-origin + a Cross-Origin-Embedder-Policy). A dev server sets those
 * headers directly (vite.config.ts coi-headers), but a static host can't — so this worker stamps them
 * onto every response instead. COEP is `credentialless` (not require-corp) so the cross-origin CDN fetch
 * below, whose response carries no CORP header, keeps working — except in WebKit, which has no credentialless:
 * there coi.ts registers this worker with `?coep=require-corp`, and that is what it stamps.
 *
 * ONE service worker owns two roles, over one path space and with no magic module namespaces:
 *   • node_modules resolver — for a request under /workspace/node_modules/, it fetches the package from the CDN
 *     internally and hands it back same-origin (the fold-in that RETIRED the old `__proxy__` route — the worker's
 *     own fetch follows the CDN's unversioned 302s and isn't bound by the document's COEP), so go-to-definition
 *     and runtime type acquisition can read dep source over ordinary fetch. Any other /workspace/ request falls
 *     through to the network, so the resolver only ADDS node_modules serving. The real workspace SOURCE is NOT
 *     served here: the editor, type-checker and LSP workers read it through the zen-fs FileSystemProvider (and
 *     the shared SharedArrayBuffer, see workspace-fs.ts / zenfs-vfs.ts) — so the old IndexedDB "vfs store" serving
 *     path was retired.
 *   • COI stamping — every other response is passed through with the isolation headers added.
 *
 * Registered by coi.ts (in prod to provide isolation; in dev, additionally, for the resolver). Pattern
 * adapted from github.com/gzuidhof/coi-serviceworker (MIT). Bundled as an ES MODULE (sw.config.ts) so it can
 * import the hub below; registered {type:module} (coi.ts / server-bridge.ts).
 */
import { createHub, createRpcClient, portTransport, serving } from "@brianjenkins94/hub";
import { observe } from "@brianjenkins94/observability";
import { NETWORK_PROBES } from "./shared/architecture";
import { installCookiePaths } from "./shared/cookie-paths";
import { installPageTap, PAGE_TAP, PREVIEW_WINDOW } from "./shared/page-tap";
import { cookieOf, cookiePath } from "./shared/server-cookies";
import { installSocketGate } from "./shared/socket-gate";
import type { VirtualPath } from "./shared/virtual-path";
import { parseVirtual, socketsOf, virtualUrl } from "./shared/virtual-path";

// The SW is a first-class hub node. Its otherwise-invisible lifecycle (CDN fallbacks, dev-server relays,
// errors) is recorded through a source-scoped logger whose records — timed SPANS included — ride the hub to
// the page's `$sys.log.>` collector. It links to the page over a DEDICATED hub port (the {type:"hub"} message
// below). Standalone until linked — records just drop, by design.
//
// The SW holds NO state worth keeping: the browser stops an idle one and starts a fresh global on the next event,
// so everything it needs is asked for per request (over the hub) and nothing is remembered between them.
//
// One SW serves EVERY tab of the origin, and each tab's root hub links to it. Those links are non-transit: tabs are
// never joined through the SW.
const swHub = createHub({ "id": "sw" });
// (what a preview's page asks of other sites, decided at the gate, goes on unprobed: it's the program's traffic, kept in
// its run, not the editor's architecture)
const unprobedFetch = globalThis.fetch;
// Its logs and uncaught errors, and its hub + upstream requests (CDN) on $sys.arch.
const { "log": swLog } = observe(swHub, { "network": NETWORK_PROBES });

// Anything else: fetched, isolation-stamped. A request that fails on the network (offline, a host that doesn't answer,
// the page going away) is a network error for the page either way: answered as one, rather than a rejection respondWith
// leaves uncaught here — which the editor would report as an error of its own.
async function passThrough(request, unprobed = false) {
	return (unprobed ? unprobedFetch : fetch)(request).then(stamp).catch((error: unknown) => {
		console.warn("[coi-serviceworker] network error:", request.url, String(error));

		return Response.error();
	});
}

// ── node_modules resolver (CDN fallback) ──────────────────────────────────────────────────────────────────
const WORKSPACE_ROOT = "/workspace/";                 // requests here resolve deps against node_modules → CDN
const NODE_MODULES = "/workspace/node_modules/";      // where bare specifiers resolve; CDN-fallback on a miss
const CDN = "https://unpkg.com";                      // node_modules miss → fetched here, served same-origin
// /workspace/ (WORKSPACE_ROOT) is under the site's root, whatever its prefix: on GitHub Pages the SW is scoped to /editor/.

// Split a node_modules-relative path ("<pkg>/<sub>" or "<pkg>") into package + subpath, honouring scopes.
function splitPackage(rel) {
	const at = rel[0] === "@" ? rel.indexOf("/", rel.indexOf("/") + 1) : rel.indexOf("/");

	return { "pkg": at === -1 ? rel : rel.slice(0, at), "sub": at === -1 ? "" : rel.slice(at + 1) };
}

// The COEP this worker stamps: `credentialless`, or `require-corp` where the browser doesn't take credentialless
// (WebKit), as coi.ts registers it then (`?coep=require-corp`): the one Safari isolates with.
const COEP = new URL(globalThis.location.href).searchParams.get("coep") === "require-corp" ? "require-corp" : "credentialless";

// Statuses whose Response must not carry a body.
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

// Add cross-origin isolation headers to a response (opaque responses can't be modified — pass them through). A
// null-body status (204, 304…) gets no body: WebKit hands one over (empty) and then refuses it in a new Response.
function stamp(response) {
	if (response.status === 0) {
		return response;
	}

	const headers = new Headers(response.headers);

	headers.set("Cross-Origin-Embedder-Policy", COEP);
	headers.set("Cross-Origin-Opener-Policy", "same-origin");

	// (the run host's document, D-51: a static host that sets no headers of its own leaves this one to set too)
	if (new URL(response.url || "about:blank").pathname.endsWith("/__vscode__/run-host.html")) {
		headers.set("Document-Isolation-Policy", "isolate-and-credentialless");
	}

	return new Response(NULL_BODY.has(response.status) ? null : response.body, { "status": response.status, "statusText": response.statusText, "headers": headers });
}

// CDN fallback for a node_modules store miss (the fold-in that retired `__proxy__`). Reconstruct the CDN URL
// from the real path + `?v=` (pinned version) + `?meta` (directory listing), fetch it here — the worker's own
// fetch follows the CDN's unversioned 302 and isn't bound by the document's COEP — and hand it back
// same-origin. Serves RAW source (no import rewrite): the consumer is go-to-definition, which shows real dep
// source.
// Whether the CDN answers for `pkg@version` at all (its package.json comes with CORS), asked once per version: what
// tells a missing file from an unreachable CDN.
const answering = new Map();

function packageAnswers(pinned) {
	if (!answering.has(pinned)) {
		answering.set(pinned, fetch(CDN + "/" + pinned + "/package.json").then((response) => response.ok, () => {
			answering.delete(pinned); // unreachable now: ask again next time

			return false;
		}));
	}

	return answering.get(pinned);
}

async function fetchCdn(pathname, requestUrl) {
	// (`p`: the package an npm alias is, which the CDN has by that name — the folder is the alias's)
	const { pkg: folder, sub } = splitPackage(pathname.slice(NODE_MODULES.length));
	const pkg = requestUrl.searchParams.get("p") ?? folder;
	const meta = requestUrl.searchParams.has("meta");
	let version = requestUrl.searchParams.get("v");
	let spec = pkg + (version === null ? "" : "@" + version) + (sub === "" ? "" : "/" + sub);
	// A timed span: the collector shows `→ cdn` / `← cdn (Xms)`, so a slow/failed CDN fallback is visible.
	const span = swLog.span("editor.coi-serviceworker.cdn", { "spec": spec });

	try {
		// unpkg's redirect for an UNVERSIONED `?meta` carries no CORS header (its file redirects do), so this fetch would
		// fail on it: pin the version from the package's package.json first.
		if (meta && version === null) {
			version = (await (await fetch(CDN + "/" + pkg + "/package.json")).json()).version ?? null;
			spec = pkg + (version === null ? "" : "@" + version) + (sub === "" ? "" : "/" + sub);
		}

		// (asked twice before it's said to be missing, which is remembered: a fetch that fails in passing looks the same)
		const url = CDN + "/" + spec + (meta ? "?meta" : "");
		const response = await fetch(url).catch(() => fetch(url));
		const headers = new Headers(response.headers);

		headers.set("Cross-Origin-Embedder-Policy", COEP);
		headers.set("Cross-Origin-Opener-Policy", "same-origin");
		headers.set("Cross-Origin-Resource-Policy", "cross-origin");

		span.end({ "status": response.status });

		return new Response(response.body, { "status": response.status, "statusText": response.statusText, "headers": headers });
	} catch (error) {
		// unpkg's 404 carries no CORS header either, so a file that isn't there (tsserver probing `react/index.d.ts`,
		// whose types live in @types/react) throws here like an outage would. If the package itself answers, the CDN
		// is up and the file is missing: say 404, which the node_modules provider caches, rather than a 502 it retries.
		if (version !== null && await packageAnswers(pkg + "@" + version)) {
			span.end({ "status": 404 });

			return new Response("not found", { "status": 404, "statusText": "Not Found" });
		}

		console.error("[coi-serviceworker] cdn", spec, error);
		span.error("cdn failed", { "spec": spec, "error": String(error) });
		span.end();

		return new Response("cdn error", { "status": 502, "statusText": "Bad Gateway" });
	}
}

// Resolver: a request under /workspace/node_modules/ resolves the dep from the CDN (served same-origin); any
// other /workspace/ request passes through to the network, isolation-stamped — so this only ADDS serving of
// node_modules and can't break a fetch. (The editor + type-checker + LSP workers read the real workspace files
// through the zen-fs FileSystemProvider / shared SharedArrayBuffer, not through the SW. So the SW no longer serves
// workspace source — only the node_modules CDN fold-in remains.)
async function serveWorkspace(request, requestUrl, pathname) {
	if (pathname.startsWith(NODE_MODULES)) {
		return fetchCdn(pathname, requestUrl);
	}

	return stamp(await fetch(request));   // non-node_modules /workspace/ → network, isolation-stamped
}

// The hub link to each tab's root, by window client id (a tab relinking replaces its own; a closed tab's is dropped).
const tabLinks = new Map();

async function linkTab(clientId, port) {
	tabLinks.get(clientId)?.();
	tabLinks.set(clientId, swHub.link(portTransport(port), { "transit": false }));

	for (const id of [...tabLinks.keys()]) {
		if (id !== clientId && !(await globalThis.clients.get(id))) {
			tabLinks.get(id)();
			tabLinks.delete(id);
		}
	}
}

globalThis.addEventListener("message", (event) => {
	const data = event.data;

	// Dedicated observability link: the page hands us a hub port (observability's linkServiceWorkerHub). Link our
	// hub over it so `$sys.log.sw` records federate to the page's collector.
	if (data && data.type === "hub" && event.ports && event.ports[0]) {
		void linkTab(event.source && (event.source as unknown as Client).id, event.ports[0]).then(() => {
			swLog.info("hub linked", { "tabs": tabLinks.size });
		});
	}
});

// The browser stops an idle service worker and starts a FRESH one on the next event — a new global, whose hub no
// page has linked (the page only relinks on controllerchange, which a restart doesn't fire). Unlinked, the SW
// drops out of the tree: its logs and architecture reports vanish. So on every start, ask the window clients for a hub port
// (only the app realm's linkServiceWorkerHub answers; a first install gets linked twice, harmlessly).
void globalThis.clients.matchAll({ "type": "window" }).then((clients) => {
	for (const client of clients) {
		client.postMessage({ "type": "sw-needs-hub" });
	}
});

const rpc = createRpcClient(swHub);
// (a tab's root links only after this worker starts: a request may get here first)
const RESPONDER_WAIT_MS = 10_000;

// Add the isolation and iframe-embedding headers a dev server's response needs, and the JS Self-Profiling policy, so the
// editor can profile a preview's page (shell/preview-profile.ts): a Profiler can be made only in a document served with it.
function virtualHeaders(source) {
	const headers = new Headers(source || {});

	headers.set("Document-Policy", "js-profiling");
	headers.set("Cross-Origin-Embedder-Policy", COEP);
	headers.set("Cross-Origin-Opener-Policy", "same-origin");
	headers.set("Cross-Origin-Resource-Policy", "cross-origin");
	headers.delete("X-Frame-Options");

	return headers;
}

// One exchange with the server on `port` (a dev server in the node worker, or a run's own; over the hub — editor-api's
// `exchanges` is the other end): both bodies stream. A body that fits in its first REQUEST_PIECE goes whole with the
// request; a longer one follows in writes, each sent once the server has taken the last. The answer comes at its head;
// the rest of its body is read a piece at a time as the page reads it, and the page going away cancels it. Every call
// goes the request's way (its route and port), so it reaches the same server.
const REQUEST_PIECE = 262144;
const EXCHANGE_CALL = { "timeoutMs": 30000, "waitForResponderMs": RESPONDER_WAIT_MS };

// The start of a request's body: up to REQUEST_PIECE of it, and whether there's more (its reader, to go on with).
async function requestStart(request) {
	if (request.method === "GET" || request.method === "HEAD") {
		return { "body": undefined, "rest": undefined };
	}

	if (request.body === null || request.body === undefined) {
		return { "body": new Uint8Array(await request.arrayBuffer()), "rest": undefined };
	}

	const reader = request.body.getReader();
	const pieces = [];
	let bytes = 0;

	for (;;) {
		const { done, value } = await reader.read();

		if (done) {
			return { "body": joinBytes(pieces), "rest": undefined };
		}

		pieces.push(value);
		bytes += value.byteLength;

		if (bytes >= REQUEST_PIECE) {
			return { "body": joinBytes(pieces), "rest": reader };
		}
	}
}

function joinBytes(pieces) {
	const joined = new Uint8Array(pieces.reduce((total, piece) => total + piece.byteLength, 0));
	let at = 0;

	for (const piece of pieces) {
		joined.set(piece, at);
		at += piece.byteLength;
	}

	return joined;
}

// Send the rest of a request's body in writes: `first` (what requestStart read), then what's left of `reader`.
async function sendBody(call, first, reader) {
	try {
		let ok = (await call({ "write": first })).ok;

		while (ok) {
			const { done, value } = await reader.read();

			ok = (await call(done ? { "end": true } : { "write": value })).ok && !done;
		}
	} catch (error) {
		swLog.warn("request body not sent", { "error": String(error) });
	}

	void reader.cancel().catch(() => undefined);
}

// Answer `request` from the server on `port` in `tab`, as `path` on it.
// ── a preview's outside calls ──────────────────────────────────────────────────────────────────
// The worker holds no policy: it asks this tab's workbench (workbench/previews/preview-gate.ts, F-65), which may ask a person, in the
// preview's window. It fails closed: a tab that can't be reached is a refusal.
const DECIDE = { "timeoutMs": 300000, "waitForResponderMs": 10000 };
const SOCKET_GATE = "/__capability";

// (the workbench's decision: allowed or not, or what a rule gives in the call's place)
type Decision = { "allow"?: boolean; "given"?: { "value": unknown } };

async function decideCall(tab, port, capability, resource): Promise<Decision> {
	try {
		return await rpc.request(`capability.decide.${tab}`, { "port": port, "capability": capability, "resource": resource }, DECIDE) as Decision;
	} catch (error) {
		swLog.error("capability.decide unreachable: refusing", { "capability": capability, "error": String(error) });

		return { "allow": false };
	}
}

const LOCAL = /^(?:localhost|127\.0\.0\.1|\[::1\])$/u;

// Where a socket of a preview's page goes: to the editor's own address, the page's server, as its other absolute addresses
// do; to localhost, the server of the tab's run on that port, as its fetches do, or the machine's; anywhere else is asked
// about.
async function socketTo(preview, resource) {
	const url = new URL(resource);
	const at = url.host === globalThis.location.host
		? { "port": preview.port, "rest": url.pathname, ...parseVirtual(url.pathname) }
		: { "port": Number(url.port || "80"), "rest": url.pathname };

	if (url.host === globalThis.location.host || (LOCAL.test(url.hostname) && serving(swHub, `virtual.request.${preview.tab}.${String(at.port)}`))) {
		return { "served": { "channel": socketsOf(preview.tab, at.port), "path": (at.rest || "/") + url.search } };
	}

	return LOCAL.test(url.hostname) || url.hostname === globalThis.location.hostname
		? { "allow": true }
		: { "allow": (await decideCall(preview.tab, preview.port, "net.ws", resource)).allow === true };
}

// A fetch or an XHR a preview's page makes outside its own server. (What it loads, its scripts and images and packages, isn't
// asked about: it's the page being what it is.)
async function gatedFetch(event, request) {
	let preview;

	try {
		const client = await globalThis.clients.get(event.clientId);

		preview = client ? parseVirtual(new URL(client.url).pathname) : undefined;
	} catch {
		preview = undefined;
	}

	if (preview === undefined) {
		return passThrough(request);
	}

	// (a server of its tab's run, at localhost, answers it, as its own server answers it: it isn't the world, D-29)
	const url = new URL(request.url);
	const port = Number(url.port || "80");

	if (LOCAL.test(url.hostname) && serving(swHub, `virtual.request.${preview.tab}.${String(port)}`)) {
		return handleVirtualRequest(request, preview.tab, port, url.pathname + url.search);
	}

	const answer = await decideCall(preview.tab, preview.port, "net", request.url);

	// (what a rule gives in its place, text as it is and anything else as JSON: the call isn't made)
	if (answer.given !== undefined) {
		return typeof answer.given.value === "string" ? new Response(answer.given.value) : Response.json(answer.given.value);
	}

	if (answer.allow !== true) {
		return Response.error();
	}

	return passThrough(request, true);
}

// A preview's page, with the gate on its sockets and the tap that tells the editor what it says (D-56) first, before anything
// of its own runs: a script each, so neither stops the other.
function withEditorScripts(html, prefix) {
	// eslint-disable-next-line webawesome/no-html-in-strings -- it goes in the page of someone's app, whatever that's written in: a worker has no document to build it with
	const script = `<script>(${installSocketGate.toString()})(${JSON.stringify(prefix + SOCKET_GATE)});</script><script>(${installCookiePaths.toString()})(${JSON.stringify(cookieServers(prefix))});</script><script>(${installPageTap.toString()})(${JSON.stringify(PAGE_TAP)}, ${JSON.stringify(PREVIEW_WINDOW)});</script>`;
	const head = /<head[^>]*>/iu.exec(html);

	return head === null ? script + html : html.slice(0, head.index + head[0].length) + script + html.slice(head.index + head[0].length);
}

// ── a server's cookies (F-98) ──────────────────────────────────────────────────────────────────────────────
// A Response made here can't set a cookie, and a request heard here doesn't say its own, so both go through the browser's
// cookieStore. It reads a service worker only the cookies at paths under its own script, so each is kept there too, where
// nothing is ever asked for: that's what a server is sent. The page's copy is at its server's address, and one that's
// HttpOnly has none.
interface CookieStore {
	"set": (cookie: { "name": string; "value": string; "path": string; "expires"?: number; "sameSite": string }) => Promise<void>;
	"delete": (cookie: { "name": string; "path": string }) => Promise<void>;
	"getAll": (options: { "url": string }) => Promise<{ "name": string; "value": string }[]>;
}

const { cookieStore } = globalThis as unknown as { "cookieStore"?: CookieStore };

// Where a server's cookies are kept, by its address's prefix: the page's, then what the server is sent.
function cookieServers(prefix: string): string[] {
	const { tab, port } = parseVirtual(prefix + "/");

	return [prefix, `${globalThis.location.pathname}/${tab}/${String(port)}`];
}

// (without those kept at the site's root: the editor's own, and those of whatever else this machine serves at this host)
async function cookiesFor(prefix: string, path: string): Promise<string> {
	const said = async (at: string) => (await cookieStore.getAll({ "url": globalThis.location.origin + at })).map(({ name, value }) => `${name}=${value}`);
	const site = await said(globalThis.location.pathname);

	return (await said(cookieServers(prefix)[1] + path)).filter(function(cookie) {
		const at = site.indexOf(cookie);

		if (at !== -1) {
			site.splice(at, 1);
		}

		return at === -1;
	}).join("; ");
}

async function keepCookies(lines: string[], prefix: string, path: string): Promise<void> {
	for (const line of lines) {
		const cookie = cookieOf(line, path.replace(/[?#].*$/u, ""));

		if (cookie === undefined) {
			continue;
		}

		const { httpOnly, ...kept } = cookie;

		for (const [index, server] of cookieServers(prefix).entries()) {
			const at = cookiePath(server, kept.path);

			await (kept.expires <= Date.now() || (httpOnly && index === 0) ? cookieStore.delete({ "name": kept.name, "path": at }) : cookieStore.set({ ...kept, "path": at })).catch((error: unknown) => {
				swLog.warn("cookie not kept", { "cookie": kept.name, "error": String(error) });
			});
		}
	}
}

// Each server of a tab answers its own port, at its own route: the port the program listens on. A port no one answers has no server.
async function handleVirtualRequest(request, tab, port, path) {
	const span = swLog.span("editor.coi-serviceworker.virtual", { "tab": tab, "port": port, "method": request.method, "path": path });
	const route = `virtual.request.${tab}.${String(port)}`;
	const stream = Math.random().toString(36).slice(2) + Date.now().toString(36);
	const call = (step) => rpc.request(route, { "port": port, "stream": stream, ...step }, EXCHANGE_CALL);

	try {
		// (what the browser would add on its way to a server: what it's for, and how it was asked)
		const headers = { "sec-fetch-dest": request.destination === "" ? "empty" : request.destination, "sec-fetch-mode": request.mode };

		request.headers.forEach((value, key) => {
			headers[key] = value;
		});

		// (another server of the tab's, asked at localhost, is sent them only when the page says so, as another origin is)
		const address = parseVirtual(new URL(request.url).pathname);
		const own = new URL(request.url).origin === globalThis.location.origin || request.credentials === "include";
		const prefix = virtualUrl(SITE.pathname, tab, port).replace(/\/$/u, "");
		const cookie = cookieStore === undefined || !own || request.credentials === "omit"
			? ""
			: await cookiesFor(prefix, path).catch(function(error: unknown) {
				swLog.warn("cookies not read", { "error": String(error) });

				return "";
			});

		if (cookie !== "") {
			headers["cookie"] = cookie;
		}

		const { body, rest } = await requestStart(request);
		const answering = rpc.request(route, { "port": port, "method": request.method, "url": path, "headers": headers, "body": rest === undefined ? body : undefined, "more": rest === undefined ? undefined : true, "stream": stream }, EXCHANGE_CALL);

		if (rest !== undefined) {
			void sendBody(call, body, rest);
		}

		const response = await answering as { "status": number; "statusText"?: string; "headers": Record<string, string>; "cookies"?: string[]; "body"?: Uint8Array<ArrayBuffer>; "stream"?: unknown };

		if (cookieStore !== undefined && own) {
			await keepCookies(response.cookies ?? [], prefix, path);
		}

		span.end({ "status": response.status, "streamed": response.stream !== undefined });

		const nullBody = NULL_BODY.has(response.status) || request.method === "HEAD";

		if (nullBody && response.stream !== undefined) {
			void call({ "cancel": true }).catch(() => undefined);
		}

		let content: BodyInit = response.stream === undefined ? response.body : streamedBody(call, response.body);

		// A page of the server, when it's come whole: what it says is heard, and its sockets are asked about.
		if (request.mode === "navigate" && address !== undefined && response.stream === undefined && /html/iu.test(new Headers(response.headers || {}).get("content-type") ?? "")) {
			content = withEditorScripts(new TextDecoder().decode(Uint8Array.from(response.body)), address.prefix);
			delete response.headers["content-length"];
			delete response.headers["Content-Length"];
		}

		return new Response(nullBody ? null : content, { "status": response.status, "statusText": response.statusText, "headers": virtualHeaders(response.headers) });
	} catch (error) {
		if (error.code === "no-responder") {
			span.end({ "status": 503 });

			return new Response(`No server listening on port ${String(port)}`, {
				"status": 503,
				"statusText": "Service Unavailable",
				"headers": virtualHeaders({ "content-type": "text/plain" })
			});
		}

		span.error("dev server unreachable", { "error": String(error) });
		span.end();

		return new Response(`dev server unreachable: ${error.message}`, { "status": 502, "headers": virtualHeaders({ "content-type": "text/plain" }) });
	}
}

// The rest of a streamed answer's body, read from the server as the page reads it (a read with nothing yet answers empty
// after a while, and is asked again), starting with `first`.
function streamedBody(call, first) {
	return new ReadableStream({
		"start": (controller) => {
			if (first.byteLength > 0) {
				controller.enqueue(first);
			}
		},
		"pull": async (controller) => {
			const piece = await call({ "read": true });

			// (not a piece: the server's gone — its run stopped)
			if (piece === null || typeof piece !== "object" || !(piece.body instanceof Uint8Array)) {
				controller.close();

				return;
			}

			if (piece.body.byteLength > 0) {
				controller.enqueue(piece.body);
			}

			if (piece.done) {
				controller.close();
			}
		},
		"cancel": () => {
			void call({ "cancel": true }).catch(() => undefined);
		}
	}, { "highWaterMark": 0 });
}

// A new worker takes over at once, rather than waiting for every tab to close: it holds nothing worth keeping, and a tab left on an
// old one would go on being gated, or not, by what it says.
globalThis.addEventListener("install", () => {
	void globalThis.skipWaiting();
});
globalThis.addEventListener("activate", (event) => {
	event.waitUntil(globalThis.clients.claim());
});

// ── a test's routes (packages/playwright's page.route) ───────────────────────────────────────────────────────
// While a tab's tests have routes, its previews' requests are its shell's first (shell/preview-routes.ts): held for a
// route's handler, which fulfills, aborts or continues them; one no route matches goes on at once.
const routing = new Set();

// (a test's own API, and the files its editor starts with)
const TESTS_OWN = /^\/__test-(?:api|files)\//u;

// (a test's route's answer, as @brianjenkins94/playwright's route.ts makes it: one of these)
type RouteAnswer = { "continue"?: true; "abort"?: string; "fulfill"?: { "status": number; "headers": Record<string, string>; "body": string } };

swHub.subscribe("playwright.routes", (data) => {
	const told = data as { "routing"?: boolean; "tab"?: string } | undefined;

	if (told?.routing === true) {
		routing.add(told.tab);
	} else {
		routing.delete(told?.tab);
	}
});

const bytesToBase64 = (bytes) => {
	let binary = "";

	for (const byte of bytes) {
		binary += String.fromCodePoint(byte);
	}

	return btoa(binary);
};

async function routedFirst(event, answerer) {
	const request = event.request;
	let preview = answerer.preview;
	let client;

	try {
		client = event.clientId ? await globalThis.clients.get(event.clientId) : undefined;
		preview ??= client ? parseVirtual(new URL(client.url).pathname) : undefined;
	} catch {
		preview = undefined;
	}

	// A preview's tab, or with no server's address (a test's window: an editor driven by a spec), every tab that's routing,
	// the window known by its addresses: the referrer's, which follows the page's history, unless it's cut to its origin, and
	// where it loaded.
	const asked = preview === undefined ? [...routing].map((tab) => ({ "tab": tab, "port": 0 })) : routing.has(preview.tab) ? [preview] : [];

	if (asked.length === 0) {
		return answerer.answer();
	}

	const answer = await swLog.span("editor.coi-serviceworker.route", { "op": request.method, "port": asked[0].port }, async (span) => {
		const headers = {};

		request.headers.forEach((value, key) => {
			headers[key] = value;
		});

		const body = request.method === "GET" || request.method === "HEAD" ? undefined : bytesToBase64(new Uint8Array(await request.clone().arrayBuffer()));
		let answered: RouteAnswer = { "continue": true };

		for (const { tab, port } of asked) {
			answered = await rpc.request(`playwright.route.${tab}`, { "port": port, "clients": [request.referrer, client?.url], "url": request.url, "method": request.method, "headers": headers, "body": body, "resourceType": request.destination || "fetch" }, { "timeoutMs": 120000, "waitForResponderMs": 2000 }).then((answer) => answer as RouteAnswer, (error: unknown) => {
				span.warn("the routes didn't answer: continued", { "error": String(error) });

				return { "continue": true };
			});

			if (answered.continue !== true) {
				break;
			}
		}

		span.end({ "answer": Object.keys(answered)[0] });

		return answered;
	});

	if (answer.abort !== undefined) {
		return Response.error();
	}

	if (answer.fulfill !== undefined) {
		const { status, headers, body } = answer.fulfill;

		if (status >= 300 && status < 400 && headers["location"] !== undefined) {
			return Response.redirect(new URL(headers["location"], request.url).href, status);
		}

		return new Response(NULL_BODY.has(status) ? null : Uint8Array.from(atob(body), (character) => character.codePointAt(0)), { "status": status, "headers": headers });
	}

	return answerer.answer();
}

// How a request is answered here: a function to answer it, or nothing, for the browser to.
// Where the site's files are: this worker is one of them, at its root.
const SITE = new URL(".", globalThis.location.href);

// A repository's address, `<owner>/<repo>` under the site's root (shell/address.ts), loaded as a page, is the editor's
// page. A host with no Worker, as GitHub Pages, answers it with 404.html, that page, as a 404: it's a 200.
function isRepoPage(request) {
	const { pathname } = new URL(request.url);

	return request.mode === "navigate" && pathname.startsWith(SITE.pathname) && /^[\w.-]+\/[\w.-]+$/u.test(pathname.slice(SITE.pathname.length));
}

const refererOf = (request) => (request.referrer ? parseVirtual(new URL(request.referrer).pathname) : undefined);

// Which run's server each page is of, by where its window loaded: a referrer says too, but the browser cuts one past 4,096
// characters to its origin, and it follows the page's history out of its server's addresses.
const pageOf = new Map<string, VirtualPath | undefined>();

function answererOf(event) {
	const request = event.request;
	const requestUrl = new URL(request.url);
	const pathname = requestUrl.pathname;

	// A dev server's address: <base>/__virtual__/<tab>/<port>/…
	const virtual = parseVirtual(pathname);

	// A preview's page, asking about a socket (shared/socket-gate.ts).
	if (virtual !== undefined && virtual.rest === SOCKET_GATE && request.method === "POST") {
		return { "answer": () => request.json().then(async ({ capability, resource }) => Response.json(capability === "net.ws" ? await socketTo(virtual, resource) : { "allow": (await decideCall(virtual.tab, virtual.port, capability, resource)).allow === true })) };
	}

	if (virtual !== undefined) {
		return { "preview": virtual, "answer": () => handleVirtualRequest(request, virtual.tab, virtual.port, (virtual.rest || "/") + requestUrl.search) };
	}

	// Module resolver: <site>/workspace/… (node_modules CDN fallback), its logical /workspace/… path what the CDN URL is made
	// from. Only at the site's root: a server in a preview has addresses of its own with /workspace/ in them, as Vite's
	// /@fs/workspace/… is.
	if (pathname.startsWith(SITE.pathname + WORKSPACE_ROOT.slice(1))) {
		return { "answer": () => serveWorkspace(request, requestUrl, pathname.slice(SITE.pathname.length - 1)) };
	}

	// A test's API (shell/session.ts: ?api=/__test-api on a localhost editor), or the files its editor starts with
	// (shared/instance.ts): nothing serves them but a test's routes.
	if (requestUrl.origin === globalThis.location.origin && TESTS_OWN.test(pathname)) {
		return { "fromPreview": true, "answer": () => passThrough(request) };
	}

	// This editor's workbench and its ESLint bundle, which one served in it asks for by their address here
	// (app/workbench-site.ts, eslint/bundle-site.ts).
	if (requestUrl.origin === globalThis.location.origin && pathname.startsWith(SITE.pathname + "__vscode__/") && /^(?:eslint\/.+|host\.html|made-from\.json)$/u.test(pathname.slice((SITE.pathname + "__vscode__/").length))) {
		return { "answer": () => passThrough(request) };
	}

	// A same-origin request with no address, but from a page of a server: the app used an absolute path or
	// navigated. Keep it inside its server: sent to its address there, so a module's own imports are its server's too
	// (one answered here would resolve them against the address it was asked by). Origin-guarded, so a cross-origin import (react from the CDN) is never hijacked.
	if (requestUrl.origin === globalThis.location.origin) {
		const from = refererOf(request) ?? pageOf.get(event.clientId);

		if (from !== undefined) {
			const target = pathname + requestUrl.search;

			const follows = request.mode === "navigate" || (request.method === "GET" && request.redirect === "follow");

			return { "preview": from, "answer": () => (follows ? Response.redirect(requestUrl.origin + from.prefix + target, 302) : handleVirtualRequest(request, from.tab, from.port, target)) };
		}
	}

	// A range/only-if-cached cross-origin request can't be re-fetched here — leave it to the browser.
	if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
		return undefined;
	}

	// A preview's fetch to somewhere else is decided. (`destination` is empty for a fetch or an XHR.)
	if (requestUrl.origin !== globalThis.location.origin && request.destination === "" && event.clientId) {
		return { "fromPreview": true, "answer": () => gatedFetch(event, request) };
	}

	if (isRepoPage(request)) {
		return { "answer": () => passThrough(request).then((response) => (response.status === 404 ? new Response(response.body, { "status": 200, "headers": response.headers }) : response)) };
	}

	// Everything else passes straight through with COI stamping.
	return { "answer": () => passThrough(request) };
}

const answered = (event, answerer) => (routing.size > 0 && (answerer.preview !== undefined || answerer.fromPreview === true) ? routedFirst(event, answerer) : answerer.answer());

globalThis.addEventListener("fetch", (event) => {
	const { clientId, request } = event;

	// (what the browser is left to answer is known at once, so only what's always answered here waits to know its page)
	if (clientId && !pageOf.has(clientId) && request.cache !== "only-if-cached" && new URL(request.url).origin === globalThis.location.origin && refererOf(request) === undefined) {
		event.respondWith(globalThis.clients.get(clientId).then((client) => {
			pageOf.set(clientId, client && parseVirtual(new URL(client.url).pathname));

			return answered(event, answererOf(event));
		}));

		return;
	}

	const answerer = answererOf(event);

	if (answerer !== undefined) {
		event.respondWith(answered(event, answerer));
	}
});
