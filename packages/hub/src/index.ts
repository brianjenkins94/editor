/**
 * @brianjenkins94/hub — composable message hubs.
 *
 * A hub is a subject-routed message bus for one runtime context (a window, an iframe, a worker). Hubs compose
 * into a TREE by linking their transports: a workbench's hub links its extension pod's hub, which links each of
 * its worker hubs; a game's host hub links each box's hub. Routing is LOCAL-FIRST with INTEREST propagation —
 * a message only crosses a link if something on the far side actually subscribed to its subject — so a hub runs
 * fully standalone (it's just the root of its own tree) and only the traffic others want ever leaves it. That's
 * the whole point: the extension keeps working with no harness (its pod hub is a root), and when a harness is
 * present the pod hub links up and its surface traffic federates, without either side importing the other.
 *
 * Addressing is NATS-style dotted subjects: `render.mutation`, `log.editor`, `peer.<id>` for point-to-point.
 * Patterns use `*` (one token) and `>` (the rest): `log.>`, `peer.*`. No delivery guarantees, no persistence —
 * this is a router, not a broker; wire hubs as a TREE (no cycles): a message never goes back the way it came, and
 * that is all the loop prevention there is — a cycle wired by mistake would carry a message round it forever. (One
 * cycle is safe: one through a hub whose links are all non-transit — a multi-homed leaf, README.md.)
 *
 * What it promises, what it assumes and what it doesn't do, each promise with the test that checks it: README.md.
 *
 * Whatever goes wrong at one link or handler stays there, reported as a `fault` (see TapEvent): a throwing handler
 * doesn't stop the others or the forwarding (HubOptions.onError hears it), a frame a transport can't send is dropped,
 * a malformed frame from a peer is ignored, and a link whose transport closes is unlinked.
 */

import { isEntry } from "@brianjenkins94/util/env";

export * from "./rtc";

/** A message on the bus. `subject` is the address; `data` is the payload. */
export interface Envelope {
	"subject": string;
	"data"?: unknown;
	/** Originating hub id — diagnostics and replies (address `peer.<from>`). */
	"from"?: string;
	/** W3C-shaped trace context of the SENDING span (from @brianjenkins94/util/logger), set when a message
	 *  causes work elsewhere. The receiving seam opens a child span under it (`parentSpanId` = the sender's
	 *  span), so one operation stitches into a single trace across contexts and constructs an OTel span cleanly. */
	"traceContext"?: { "traceId": string; "parentSpanId": string };
}

/**
 * A duplex channel to one other hub. Transport-agnostic so window/MessagePort/Worker and WebSocket all plug in.
 * `listen` registers the sink and returns a disposer.
 *
 * The contract: once both ends listen, a transport is RELIABLE and ORDERED — what's sent arrives, once, in the order
 * sent (a MessagePort, a WebSocket). Interest is sent as deltas, so a frame lost or reordered later would leave the two
 * ends disagreeing about who wants what. The one loss tolerated is at the start, before the other end listens (a
 * window's postMessage): the `hello` handshake recovers it.
 */
export interface Transport {
	"send": (message: unknown) => void;
	"listen": (onMessage: (message: unknown) => void) => () => void;
	/** Call `onClose` when the channel is gone for good (a socket closed, a peer connection failed); returns a disposer.
	 *  The hub unlinks. Without it, a dead peer's link stays until its owner unlinks it. */
	"onClose"?: (onClose: () => void) => () => void;
}

/** Where a delivered message came from: the adjacent link it arrived on, or undefined for a publish on this hub. */
export interface Origin {
	"link"?: LinkInfo;
}

export type Handler = (data: unknown, envelope: Envelope, origin: Origin) => void;

export interface HubOptions {
	/** Stable id (used for `peer.<id>` addressing and diagnostics) — one subject token: no `.`. Auto-generated when
	 *  omitted. */
	"id"?: string;
	/** Hears what a handler threw (after a `handler` fault). Default: `reportError` where there is one (a browser: the
	 *  page's uncaught-error handling sees it), else `console.error`. */
	"onError"?: (error: unknown, envelope: Envelope) => void;
}

// Every hub message is wrapped under this key before it hits a transport, so a shared channel (a window with
// other postMessage traffic — HMR, devtools) never confuses foreign messages for bus traffic, and vice versa.
const WIRE = "\0hub"; // a NUL-prefixed key no ordinary postMessage payload uses (escaped, so this file stays text)

/** Control — a hub telling a link about interest (`sub`/`unsub` a subject) or, on connect, `hello`: "I've
 *  linked; re-send me your interest." `hello` makes the handshake robust on a LOSSY transport (raw window
 *  postMessage drops messages sent before the peer is listening; a MessagePort queues, so it wouldn't need it).
 *  Kept off the Envelope shape so data and control never collide. `hello` also carries the sender's hub `id`, so
 *  each end knows WHICH hub sits across a link (optional on the wire: an older peer simply stays anonymous). */
export interface Control {
	"hub": "sub" | "unsub" | "hello";
	"subject"?: string;
	"id"?: string;
	/** On every control frame: the sending hub's session — random, per Hub instance. A new one on a link means a new
	 *  hub at the other end (a reloaded frame on the same transport): what we knew of the old one is dropped. */
	"session"?: string;
	/** Set on the `hello` sent back in answer to a peer's `hello` — so an end whose first `hello` was lost still
	 *  learns our id. Never answered itself, so hellos can't ping-pong. */
	"reply"?: boolean;
}

function isControl(message: unknown): message is Control {
	const hub = (message as Control | null)?.hub;

	return typeof message === "object" && message !== null && (hub === "sub" || hub === "unsub" || hub === "hello");
}

/** The hub's own functions a subscription passes through on its way in, the engine's, and a library's internals (an
 *  event emitter's `_deliver`): never a registrant. */
const NOT_A_SITE = /^(?:_|Hub\.|Object\.<anonymous>$|new |Array\.|Map\.|Set\.|Promise\.|Generator\.|async |eval$|(?:subscribe|serve|listen|request|call|createRpcClient|registeringFunction|whenInterested|<anonymous>)$)/u;

/**
 * The function that registered a subscription, from a stack trace taken as it subscribed: the first frame outside the
 * hub with a name (Chrome's `at name (…)`, Firefox's and Safari's `name@…`). A minifier's names (three characters or
 * fewer) say nothing, so they count as none.
 */
function registeringFunction(stack: string | undefined): string | undefined {
	for (const line of (stack ?? "").split("\n").slice(1)) {
		const name = (/^\s*at (?:async )?([^\s(]+)(?: \[as [^\]]+\])? \(/u.exec(line) ?? /^([^@\s]+)@/u.exec(line))?.[1];

		const last = name?.slice(name.lastIndexOf(".") + 1);

		if (name === undefined || last === undefined || NOT_A_SITE.test(name) || NOT_A_SITE.test(last)) {
			continue;
		}

		return last.length > 3
			? last
			: undefined;
	}

	return undefined;
}

function isEnvelope(message: unknown): message is Envelope {
	return typeof message === "object" && message !== null && typeof (message as Envelope).subject === "string";
}

/** Does subscription `pattern` match `subject`? NATS semantics: `*` matches one token, `>` matches the rest. */
export function matches(pattern: string, subject: string): boolean {
	if (pattern === subject) {
		return true;
	}

	const patternTokens = pattern.split(".");
	const subjectTokens = subject.split(".");

	for (let index = 0; index < patternTokens.length; index += 1) {
		const token = patternTokens[index];

		if (token === ">") {
			return index === patternTokens.length - 1 && subjectTokens.length > index;
		}

		if (index >= subjectTokens.length || (token !== "*" && token !== subjectTokens[index])) {
			return false;
		}
	}

	return patternTokens.length === subjectTokens.length;
}

/** A subject a message may be published on: dot-separated, no empty token, no wildcard token. */
function isSubject(value: unknown): value is string {
	return typeof value === "string" && value !== "" && value.split(".").every((token) => token !== "" && token !== "*" && token !== ">");
}

/** A subscription pattern: dot-separated, no empty token, `>` only as the last token. */
function isPattern(value: unknown): value is string {
	if (typeof value !== "string" || value === "") {
		return false;
	}

	const tokens = value.split(".");

	return tokens.every((token, index) => token !== "" && (token !== ">" || index === tokens.length - 1));
}

/** A hub id: one subject token (it's addressed as one — `$rpc.reply.<id>`). */
function isId(value: unknown): value is string {
	return typeof value === "string" && value !== "" && !value.includes(".") && value !== "*" && value !== ">";
}

function assertValid(valid: boolean, what: string, value: unknown): void {
	if (!valid) {
		throw new TypeError(`hub: invalid ${what}: ${JSON.stringify(value)}`);
	}
}

/** A connected transport plus the interest tracked in each direction. */
interface Link {
	/** Stable id of this link within its hub (`link-1`, `link-2`, …) — links are otherwise anonymous objects. */
	"id": string;
	/** Id of the hub at the other end, learned from its `hello`; undefined until then (or for an older peer). */
	"peerId"?: string;
	"transport": Transport;
	/** Subjects the remote side (its whole subtree) wants — so we know what to forward to it. */
	"remoteInterest": Set<string>;
	/** Subjects we've told the remote we want — the diff base for re-advertising. */
	"advertised": Set<string>;
	/** False for a link that must not be joined to other such links (see LinkOptions). */
	"transit": boolean;
	/** The subjects of the only requests it carries, and the calls of those not yet answered (see LinkOptions). */
	"requests"?: Set<string>;
	/** The only topics it carries beside them. */
	"topics": Set<string>;
	"calls": Set<string>;
	/** The peer hub's session (Control.session), once it has sent one. */
	"session"?: string;
	"detach": () => void;
	/** Settles `link()`'s `ready`: true on the peer's first hello, false if unlinked before. */
	"settle": (ready: boolean) => void;
}

/** What `link()` returns: the unlink function, plus
 * - `id`: the link's id in this hub — what taps, `inspect()` and handlers' `origin.link` call it — so a caller can tell
 *   which messages arrived over the link it made;
 * - `ready`: resolves true once the peer's hello has arrived, and with it the peer's interest (a hub advertises its
 *   interest before every hello it sends), or false if the link is gone first. A message published before then can go
 *   nowhere: a hub forwards only what it knows the far side wants. So `await ready` before a one-off publish across a
 *   new link (or wait for `whenInterested`). */
export type LinkHandle = (() => void) & { readonly "id": string; readonly "ready": Promise<boolean> };

/** One link as `inspect()` / taps report it. */
export interface LinkInfo {
	"id": string;
	"peerId"?: string;
}

/** A hub's topology, as `inspect()` returns it: its own subscriptions and, per link, the peer plus the interest
 *  tracked in each direction. Plain data — safe to publish or JSON-serialize. */
export interface HubSnapshot {
	"id": string;
	"subscriptions": string[];
	/** Who subscribed to each pattern: the function that registered its handlers, as named in a stack trace taken when
	 *  it subscribed (the first outside the hub — `startBablr`, `installEvidence`), where a name survived the build. */
	"sites"?: Record<string, string[]>;
	"links": (LinkInfo & { "remoteInterest": string[]; "advertised": string[] })[];
}

/**
 * What a tap sees — every frame a hub handles, at the points where it actually happens:
 * - `publish`: a message originated on this hub;
 * - `deliver`: a message reached `handlers` local handlers (only when at least one matched);
 * - `send` / `receive`: a frame (envelope or control) went out on / came in from a link;
 * - `topology`: links, peers, subscriptions or interest changed — `inspect()` for the new state.
 */
export type TapEvent =
	| { "type": "publish"; "envelope": Envelope }
	| { "type": "deliver"; "envelope": Envelope; "handlers": number; "link"?: LinkInfo }
	| { "type": "send" | "receive"; "link": LinkInfo; "frame": Envelope | Control }
	| { "type": "fault"; "kind": FaultKind; "detail": string; "link"?: LinkInfo; "error"?: unknown }
	| { "type": "topology" };

/**
 * Something went wrong, and was contained:
 * - `handler`: a local handler threw (the others still ran; HubOptions.onError has the error);
 * - `send`: a transport threw sending a frame (an unclonable payload) — dropped; a control frame unlinks;
 * - `frame`: a peer sent something malformed — an invalid subject, pattern or id — ignored;
 * - `closed`: the link was unlinked — its transport closed.
 */
export type FaultKind = "handler" | "send" | "frame" | "closed";

export type Tap = (event: TapEvent) => void;

export interface LinkOptions {
	/** Default true. A hub that links SEVERAL separate trees — a debugger connected to every open tab — must not
	 *  join them into one: with `transit: false`, traffic and interest never pass from one non-transit link to
	 *  another (each tree still reaches this hub, and this hub reaches each tree), so a request in one tab can't be
	 *  answered by another tab. */
	"transit"?: boolean;
	/** The only requests the link carries, either way, by name, with the replies to them: for two hubs that serve the
	 *  same names, or share an id, and want only these of each other. */
	"requests"?: string[];
	/** Topics such a link carries too, each a whole subject. */
	"topics"?: string[];
}

/** Does `link` carry `envelope`? One of named requests carries a call of those, and what answers a call it carried. */
function carries(link: Link, { subject, data }: Envelope): boolean {
	if (link.requests === undefined || link.topics.has(subject)) {
		return true;
	}

	if (link.requests.has(subject)) {
		if (!isRpcCall(data)) {
			return false;
		}

		if (data.cancel === true) {
			return link.calls.delete(data.id);
		}

		link.calls.add(data.id);

		return true;
	}

	if (!subject.startsWith(RPC_REPLY + ".") || !isRpcReply(data) || !link.calls.has(data.id)) {
		return false;
	}

	if (!("progress" in data)) {
		link.calls.delete(data.id);
	}

	return true;
}

/** Does the far side of `link` want `subject`? A link of named requests isn't told who wants replies: it knows whose. */
function wants(link: Link, subject: string): boolean {
	return (link.requests !== undefined && subject.startsWith(RPC_REPLY + ".")) || [...link.remoteInterest].some((pattern) => matches(pattern, subject));
}

/** May a message (or interest) from link `from` pass on to link `to`? Never between two non-transit links. */
function crosses(from: Link | undefined, to: Link): boolean {
	return from === undefined || from.transit || to.transit;
}

/** How a hub's requests are traced, by whoever traces (observability installs one with the context's logger; the hub
 *  imports none): a call going out — the trace context its message carries — and a call being served, which continues
 *  the caller's trace when it sent one. Each answers with how it ended: nothing, or why it failed. */
export interface RpcTracer {
	"call": (name: string) => { "traceContext"?: Envelope["traceContext"]; "end": (error?: string) => void };
	"serve": (name: string, traceContext: Envelope["traceContext"] | undefined, from: string | undefined) => { "end": (error?: string) => void };
}

export class Hub {
	public readonly id: string;
	/** Traces this hub's requests, made and served (RpcTracer), when something installed one. */
	public rpcTracer: RpcTracer | undefined;

	private readonly links = new Set<Link>();
	// subject pattern → local handlers subscribed to it.
	private readonly handlers = new Map<string, Set<Handler>>();
	/** Each handler's registering function (registeringFunction), where one could be named. */
	private readonly sites = new Map<Handler, string>();
	private readonly taps = new Set<Tap>();
	private linkIdPool = 0;
	/** This Hub instance, as its peers tell it from another that took its place (Control.session). */
	private readonly session = Math.random().toString(36).slice(2, 12);
	private readonly onError: (error: unknown, envelope: Envelope) => void;

	public constructor(options: HubOptions = {}) {
		this.id = options.id ?? "hub-" + Math.random().toString(36).slice(2, 10);
		assertValid(isId(this.id), "hub id", this.id);
		this.onError = options.onError ?? ((error) => {
			const report = (globalThis as { "reportError"?: (error: unknown) => void }).reportError;

			if (report === undefined) {
				console.error(error);
			} else {
				report(error);
			}
		});
	}

	/** Subscribe a local handler to a subject (or pattern). Returns an unsubscribe function. */
	public subscribe(subject: string, handler: Handler): () => void {
		assertValid(isPattern(subject), "subscription pattern", subject);

		let set = this.handlers.get(subject);

		if (set === undefined) {
			set = new Set();
			this.handlers.set(subject, set);
		}

		set.add(handler);

		const site = registeringFunction(new Error("where a subscription came from").stack);

		if (site !== undefined) {
			this.sites.set(handler, site);
		}

		this.readvertise();
		this.emit({ "type": "topology" });

		return () => {
			const current = this.handlers.get(subject);

			if (current === undefined) {
				return;
			}

			current.delete(handler);
			this.sites.delete(handler);

			if (current.size === 0) {
				this.handlers.delete(subject);
			}

			this.readvertise();
			this.emit({ "type": "topology" });
		};
	}

	/** Publish a message. It reaches every local handler and every linked subtree that wants the subject.
	 *  Pass `traceContext` (the caller's active span) when this message causes work a receiver should trace. */
	public publish(subject: string, data?: unknown, options: { "traceContext"?: Envelope["traceContext"] } = {}): void {
		assertValid(isSubject(subject), "subject", subject);

		const envelope: Envelope = {
			"subject": subject,
			"data": data,
			"from": this.id,
			"traceContext": options.traceContext
		};

		this.emit({ "type": "publish", "envelope": envelope });
		this.route(envelope, undefined);
	}

	/** Would a message on `subject` published HERE reach anyone right now — a local handler, or a link whose subtree
	 *  wants it? */
	public interested(subject: string): boolean {
		for (const pattern of this.handlers.keys()) {
			if (matches(pattern, subject)) {
				return true;
			}
		}

		for (const link of this.links) {
			for (const pattern of link.remoteInterest) {
				if (matches(pattern, subject)) {
					return true;
				}
			}
		}

		return false;
	}

	/** Resolve true once `subject` would reach someone (see `interested`), or false after `timeoutMs` — for a one-off
	 *  message that mustn't be lost to a link whose interest hasn't arrived yet. (For state, publishing on every change
	 *  is simpler and self-healing.) */
	public whenInterested(subject: string, timeoutMs: number): Promise<boolean> {
		if (this.interested(subject)) {
			return Promise.resolve(true);
		}

		return new Promise((resolve) => {
			const finish = (value: boolean): void => {
				clearTimeout(timer);
				untap();
				resolve(value);
			};

			const timer = setTimeout(() => { finish(false); }, timeoutMs);
			const untap = this.tap((event) => {
				if (event.type === "topology" && this.interested(subject)) {
					finish(true);
				}
			});
		});
	}

	/** This hub's topology right now: subscriptions, links, their peers and the interest in each direction. */
	public inspect(): HubSnapshot {
		return {
			"id": this.id,
			"subscriptions": [
				...this.handlers.keys()
			],
			"sites": Object.fromEntries([...this.handlers].flatMap(([pattern, set]) => {
				const names = [
					...new Set([...set].flatMap((handler) => this.sites.get(handler) ?? []))
				];

				return names.length === 0
					? []
					: [
							[pattern, names]
						];
			})),
			"links": [...this.links].map((link) => ({
				"id": link.id,
				"peerId": link.peerId,
				"remoteInterest": [...link.remoteInterest],
				"advertised": [...link.advertised]
			}))
		};
	}

	/** Observe every frame this hub handles (see `TapEvent`). For diagnostics — a tap must not publish on this hub
	 *  synchronously (it would observe itself); batch and publish later instead. A throwing tap is ignored. Returns
	 *  a disposer. */
	public tap(tap: Tap): () => void {
		this.taps.add(tap);

		return () => { this.taps.delete(tap); };
	}

	private emit(event: TapEvent): void {
		for (const tap of this.taps) {
			try {
				tap(event);
			} catch { /* diagnostics must never break routing */ }
		}
	}

	private fault(kind: FaultKind, detail: string, link?: Link, error?: unknown): void {
		this.emit({
			"type": "fault",
			"kind": kind,
			"detail": detail,
			...link === undefined
				? {}
				: {
						"link": { "id": link.id, "peerId": link.peerId }
					},
			...error === undefined
				? {}
				: { "error": error }
		});
	}

	/** Link another hub over `transport` (both ends call `link`, one per channel end). The two hubs now
	 *  federate: interest and matching messages flow across. Returns an unlink function, with `ready` (see
	 *  LinkHandle). Wire a TREE. */
	public link(transport: Transport, options: LinkOptions = {}): LinkHandle {
		this.linkIdPool += 1;

		let settle: (ready: boolean) => void = () => undefined;
		const ready = new Promise<boolean>((resolve) => { settle = resolve; });
		const link: Link = {
			"id": "link-" + this.linkIdPool,
			"transport": transport,
			"remoteInterest": new Set(),
			"advertised": new Set(),
			"transit": options.transit !== false,
			"requests": options.requests === undefined
				? undefined
				: new Set(options.requests.map(rpcCallSubject)),
			"topics": new Set(options.topics),
			"calls": new Set(),
			"detach": () => undefined,
			"settle": settle
		};
		const disposers = [
			transport.listen((raw) => { this.receive(link, raw); })
		];

		if (transport.onClose !== undefined) {
			disposers.push(transport.onClose(() => {
				if (this.links.has(link)) {
					this.fault("closed", "the transport closed", link);
					this.unlink(link);
				}
			}));
		}

		link.detach = () => {
			for (const dispose of disposers) {
				dispose();
			}
		};

		this.links.add(link);
		this.emit({ "type": "topology" });
		this.readvertise(); // tell the new link everything we (and our other links) want
		// ask it to (re-)send its interest, in case ours/theirs raced a lossy transport — and say who we are
		this.wire(link, { "hub": "hello", "id": this.id });

		return Object.assign(() => { this.unlink(link); }, {
			"id": link.id,
			"ready": ready
		});
	}

	private unlink(link: Link): void {
		if (!this.links.delete(link)) {
			return;
		}

		link.detach();
		link.settle(false);
		this.emit({ "type": "topology" });
		this.readvertise(); // our aggregate interest may have shrunk for the remaining links
	}

	private receive(link: Link, raw: unknown): void {
		if (!this.links.has(link)) {
			return; // unlinked while this frame was on its way
		}

		const message = (raw as Record<string, unknown> | null | undefined)?.[WIRE];

		if (!isControl(message) && !isEnvelope(message)) {
			return; // not hub traffic (a shared channel), or not a frame we know
		}

		if (this.taps.size > 0) {
			this.emit({
				"type": "receive",
				"link": { "id": link.id, "peerId": link.peerId },
				"frame": message
			});
		}

		if (isControl(message)) {
			this.control(link, message);

			return;
		}

		if (!isSubject(message.subject) || (message.from !== undefined && !isId(message.from))) {
			this.fault("frame", `a message on ${JSON.stringify(message.subject)} from ${JSON.stringify(message.from)}`, link);

			return;
		}

		if (!carries(link, message)) {
			return; // the other end may not name the same requests
		}

		this.route(message, link);
	}

	private control(link: Link, message: Control): void {
		// A new session is a new hub at the other end (the old one gone without a word — a frame reloaded on the same
		// transport): the interest it held, and what we told it, went with it. The new one's interest follows.
		if (typeof message.session === "string" && message.session !== link.session) {
			if (link.session !== undefined) {
				link.remoteInterest.clear();
				link.advertised.clear();
				this.emit({ "type": "topology" });
				this.readvertise();
			}

			link.session = message.session;
		}

		if (message.hub === "hello") {
			this.hello(link, message);
		} else {
			this.interest(link, message);
		}
	}

	private hello(link: Link, message: Control): void {
		if (message.id !== undefined && !isId(message.id)) {
			this.fault("frame", `a hello naming the peer ${JSON.stringify(message.id)}`, link);
		} else if (message.id !== undefined && message.id !== link.peerId) {
			link.peerId = message.id;
			this.emit({ "type": "topology" });
		}

		// Peer (re)connected and may have missed our interest (a lossy transport can drop what we sent before it was
		// listening). Forget what we think it knows and re-send our full interest — BEFORE answering, so every hello we
		// send follows our interest: a peer that has our hello knows what we want.
		link.advertised.clear();
		this.readvertise();

		if (message.reply !== true) {
			this.wire(link, { "hub": "hello", "id": this.id, "reply": true });
		}

		// The peer's interest came ahead of its hello (the same rule, on its side): it's known now.
		link.settle(true);
	}

	private interest(link: Link, message: Control): void {
		const { subject } = message;

		if (subject === undefined) {
			return;
		}

		if (message.hub === "unsub") {
			if (link.remoteInterest.delete(subject)) {
				this.emit({ "type": "topology" });
				this.readvertise(); // a link's interest changed → what we advertise to OTHER links may change
			}

			return;
		}

		if (!isPattern(subject)) {
			this.fault("frame", `interest in ${JSON.stringify(subject)}`, link);

			return;
		}

		if (link.remoteInterest.has(subject) || (link.requests?.has(subject) === false && !link.topics.has(subject))) {
			return;
		}

		link.remoteInterest.add(subject);
		this.emit({ "type": "topology" });
		this.readvertise(); // a link's interest changed → what we advertise to OTHER links may change
	}

	/** Deliver `envelope` to local handlers and forward it to interested links — never back to `from` (a tree
	 *  has no cycles, so that's all the loop-prevention we need). `from` is undefined for a local publish. */
	private route(envelope: Envelope, from: Link | undefined): void {
		// Snapshot matching handlers before invoking — a handler may (un)subscribe or (un)link mid-delivery.
		const toInvoke: Handler[] = [];

		for (const [pattern, set] of this.handlers) {
			if (matches(pattern, envelope.subject)) {
				for (const handler of set) {
					toInvoke.push(handler);
				}
			}
		}

		if (toInvoke.length > 0) {
			this.emit({
				"type": "deliver",
				"envelope": envelope,
				"handlers": toInvoke.length,
				"link": from === undefined
					? undefined
					: { "id": from.id, "peerId": from.peerId }
			});
		}

		const origin: Origin = {
			"link": from === undefined
				? undefined
				: { "id": from.id, "peerId": from.peerId }
		};

		for (const handler of toInvoke) {
			try {
				handler(envelope.data, envelope, origin);
			} catch (error) {
				// One handler's bug is its own: the others still run, and the message still goes on.
				this.fault("handler", `a handler of ${envelope.subject} threw`, from, error);

				try {
					this.onError(error, envelope);
				} catch { /* nor may the error handler break routing */ }
			}
		}

		for (const link of this.links) {
			if (link !== from && crosses(from, link) && wants(link, envelope.subject) && carries(link, envelope)) {
				this.wire(link, envelope);
			}
		}
	}

	/** Recompute, per link, the interest we should advertise to it — our own handlers plus every OTHER link's
	 *  interest (never a link's own, so interest never echoes back) — and send only the sub/unsub deltas. This
	 *  is what keeps traffic local: a link hears about a subject only when something on THIS side wants it. */
	private readvertise(): void {
		for (const link of this.links) {
			let desired = new Set<string>(this.handlers.keys());

			for (const other of this.links) {
				if (other === link || !crosses(other, link)) {
					continue;
				}

				for (const pattern of other.remoteInterest) {
					desired.add(pattern);
				}
			}

			if (link.requests !== undefined) {
				const all = [...desired];

				desired = new Set([...link.requests, ...link.topics].filter((subject) => all.some((pattern) => matches(pattern, subject))));
			}

			for (const subject of desired) {
				if (!link.advertised.has(subject)) {
					link.advertised.add(subject);
					this.wire(link, { "hub": "sub", "subject": subject });
				}
			}

			for (const subject of [...link.advertised]) {
				if (!desired.has(subject)) {
					link.advertised.delete(subject);
					this.wire(link, { "hub": "unsub", "subject": subject });
				}
			}
		}
	}

	private wire(link: Link, message: Envelope | Control): void {
		const control = isControl(message);
		const frame = control
			? { ...message, "session": this.session }
			: message;

		if (this.taps.size > 0) {
			this.emit({
				"type": "send",
				"link": { "id": link.id, "peerId": link.peerId },
				"frame": frame
			});
		}

		try {
			link.transport.send({ [WIRE]: frame });
		} catch (error) {
			// A message that can't be sent (an unclonable payload) is dropped; a control frame that can't be, means the
			// transport is broken — interest would drift — so the link goes (after this frame's caller is done with it).
			this.fault("send", `the transport threw sending ${control
				? "a " + message.hub
				: "a message on " + message.subject}`, link, error);

			if (control) {
				queueMicrotask(() => { this.unlink(link); });
			}
		}
	}
}

/** Create a hub. */
export function createHub(options?: HubOptions): Hub {
	return new Hub(options);
}

export interface PipeOptions {
	/** Drop a message sent while the other end isn't listening, like a window's postMessage. Default false: hold it
	 *  until the other end listens, like a MessagePort. */
	"lossy"?: boolean;
	/** How each message travels: call `deliver` — now, later, twice, or never — to hand it to the other end. Default:
	 *  on the next macrotask (like postMessage). */
	"schedule"?: (deliver: () => void) => void;
}

/** One end of a `pipe`. `close` closes the pipe: both ends' `onClose` fire, and nothing more is delivered. */
export type PipeEnd = Transport & { "close": () => void };

/** Two connected in-memory transports: link one hub to each end. For tests and single-process simulations — nothing
 *  to close afterwards, and nothing keeps the process alive. */
export function pipe({ lossy = false, schedule = (deliver) => { setTimeout(deliver, 0); } }: PipeOptions = {}): [PipeEnd, PipeEnd] {
	interface End { "listener"?: (message: unknown) => void; "held": unknown[]; "onClose": Set<() => void> }

	const left: End = {
		"held": [],
		"onClose": new Set()
	};
	const right: End = {
		"held": [],
		"onClose": new Set()
	};
	let closed = false;
	const close = (): void => {
		if (closed) {
			return;
		}

		closed = true;

		for (const onClose of [
			...left.onClose,
			...right.onClose
		]) {
			queueMicrotask(onClose);
		}
	};

	const transport = (self: End, other: End): PipeEnd => ({
		"send": (message) => {
			if (closed || (lossy && other.listener === undefined)) {
				return;
			}

			schedule(() => {
				if (closed) {
					return;
				}

				if (other.listener !== undefined) {
					other.listener(message);
				} else if (!lossy) {
					other.held.push(message);
				}
			});
		},
		"listen": (onMessage) => {
			self.listener = onMessage;

			// Not synchronously: a hub listens before it has registered the link the messages are for.
			for (const message of self.held.splice(0)) {
				queueMicrotask(() => { onMessage(message); });
			}

			return () => {
				if (self.listener === onMessage) {
					self.listener = undefined;
				}
			};
		},
		"onClose": (onClose) => {
			self.onClose.add(onClose);

			return () => { self.onClose.delete(onClose); };
		},
		"close": close
	});

	return [
		transport(left, right),
		transport(right, left)
	];
}

/**
 * Transport over anything with `postMessage` + `addEventListener("message")`: a `MessagePort`, a `Worker`
 * (from the page side), a worker's own global scope (`self`, from inside the worker), or a `BroadcastChannel`.
 */
export function portTransport(target: MessagePort | Worker | Window | BroadcastChannel | typeof globalThis): Transport {
	return {
		"send": (message) => { (target as MessagePort).postMessage(message); },
		"listen": (onMessage) => {
			const handler = (event: Event): void => { onMessage((event as MessageEvent).data); };

			target.addEventListener("message", handler);
			(target as MessagePort).start?.();

			return () => { target.removeEventListener("message", handler); };
		}
	};
}

/** A WebSocket-shaped endpoint: the browser `WebSocket`, the Node 24 global, or a Node `ws` socket — anything
 *  with `send` + EventTarget-style `message` events. (`readyState` is optional; 1 = OPEN, per the WS spec.) */
export interface WebSocketLike {
	"send": (data: string) => void;
	"addEventListener": (type: "message", handler: (event: { "data": unknown }) => void) => void;
	"removeEventListener": (type: "message", handler: (event: { "data": unknown }) => void) => void;
	"readyState"?: number;
}

/**
 * Transport over a WebSocket — the one link that crosses the process boundary, so a Node collector (dev-hub)
 * can join the page's hub tree. A WS carries text, so hub messages (objects) are JSON-framed on the wire; this
 * is also why records that ride it must be plain data. Link only once the socket is OPEN — interest lost to a
 * not-yet-open socket is recovered by the `hello` handshake on (re)connect. An unserializable payload (e.g. an
 * Error in a log attr) is dropped rather than thrown, so telemetry never breaks the socket. The socket's `close`
 * event (where it has one) unlinks.
 */
export function websocketTransport(ws: WebSocketLike): Transport {
	// Its `close` event, if it's an EventTarget that has one (WebSocketLike asks only for `message`).
	const events = ws as unknown as { "addEventListener": (type: string, handler: (event?: { "type"?: string }) => void) => void; "removeEventListener": (type: string, handler: (event?: { "type"?: string }) => void) => void };

	return {
		"onClose": (onClose) => {
			// Only a real close event: a socket-shaped stand-in may hand every listener every event.
			const handler = (event?: { "type"?: string }): void => {
				if (event?.type === "close") {
					onClose();
				}
			};

			events.addEventListener("close", handler);

			return () => { events.removeEventListener("close", handler); };
		},
		"send": (message) => {
			if (ws.readyState !== undefined && ws.readyState !== 1) {
				return; // not OPEN — drop; `hello` re-advertises our interest once the peer connects
			}

			let text: string;

			try {
				text = JSON.stringify(message);
			} catch {
				return; // circular / unserializable — never let a payload break the socket
			}

			ws.send(text);
		},
		"listen": (onMessage) => {
			const handler = (event: { "data": unknown }): void => {
				const raw = event.data;
				const text = typeof raw === "string"
					? raw
					: String(raw); // Node `ws` may hand back a Buffer

				try {
					onMessage(JSON.parse(text));
				} catch { /* not a JSON frame — not ours */ }
			};

			ws.addEventListener("message", handler);

			return () => { ws.removeEventListener("message", handler); };
		}
	};
}

/**
 * Transport between two windows (iframe ⇄ parent, opener ⇄ popup). Filtered by source window and, unless
 * `origin` is "*", by origin — so only the intended peer's messages are accepted. `target` may be a function, looked
 * up on each message: an iframe's window, before it's in the document.
 */
export function windowTransport(target: Window | (() => Window | null | undefined), origin = "*"): Transport {
	const peer = typeof target === "function"
		? target
		: () => target;

	return {
		"send": (message) => { peer()?.postMessage(message, origin); },
		"listen": (onMessage) => {
			const handler = (event: MessageEvent): void => {
				if (event.source !== null && event.source === peer() && (origin === "*" || event.origin === origin)) {
					onMessage(event.data);
				}
			};

			globalThis.addEventListener("message", handler as EventListener);

			return () => { globalThis.removeEventListener("message", handler as EventListener); };
		}
	};
}

// ── Request / reply ─────────────────────────────────────────────────────────────────────────────--
// The bus is fire-and-forget pub/sub; this pairs a request subject with a reply so one hub can CALL another and
// await the answer — the primitive behind "an MCP server hosted in a browser tab": a Node relay `request`s a
// tool, the tab `serve`s it and replies. The reply rides a per-requester subject (`$rpc.reply.<id>`) subscribed
// ONCE up front (via createRpcClient), so its interest reaches responders before any call — no per-call race.

const RPC_CALL = "$rpc.call"; // requests: `$rpc.call.<name>`; a responder subscribes the ones it serves
const RPC_REPLY = "$rpc.reply"; // replies: `$rpc.reply.<requester id>`, correlated by `id`

/** The subject a call to `name` travels on (a pattern works too: `rpcCallSubject("tool.>")`). */
export function rpcCallSubject(name: string): string {
	return RPC_CALL + "." + name;
}

/** The subject replies to the hub known as `id` travel on (what serve replies to: the call's `from`). */
export function rpcReplySubject(id: string): string {
	return RPC_REPLY + "." + id;
}

// A cancel rides the call's own subject (`cancel: true`, same id), so it reaches exactly the responder the call did.
// (`progress`: the caller listens for it, so one that doesn't, or is older, is never sent any)
interface RpcCall { "id": string; "replyTo": string; "args"?: unknown; "cancel"?: true; "progress"?: true }
interface RpcReply { "id": string; "result"?: unknown; "error"?: string; "progress"?: unknown }
interface Pending { "resolve": (value: unknown) => void; "reject": (error: Error) => void; "onProgress"?: (said: unknown) => void; "timer"?: ReturnType<typeof setTimeout>; "cleanup"?: () => void }

function isRpcReply(value: unknown): value is RpcReply {
	return typeof value === "object" && value !== null && typeof (value as RpcReply).id === "string";
}

function isRpcCall(value: unknown): value is RpcCall {
	const call = value as RpcCall | null;

	return typeof value === "object" && value !== null && typeof call.id === "string" && typeof call.replyTo === "string";
}

/** Why a call failed, beyond its message: nobody answered (`no-responder`: none was there within waitForResponderMs;
 *  `timeout`: no reply within timeoutMs), the responder threw (`served`), or the client went (`disposed`). An abort
 *  rejects with the signal's own reason instead. */
export type RpcErrorCode = "no-responder" | "timeout" | "served" | "disposed";

/** What a call rejects with (but for an abort): its message, and `code` to tell the cases apart without parsing it —
 *  `catch (error) { if ((error as RpcError).code === "no-responder") … }` works across realms, where instanceof doesn't. */
export class RpcError extends Error {
	public readonly code: RpcErrorCode;

	public constructor(code: RpcErrorCode, message: string) {
		super(message);
		this.name = "RpcError";
		this.code = code;
	}
}

export interface RpcRequestOptions {
	/** Reject after this long (default 15s). `Infinity` = never — for a caller that owns cancellation via `signal`. */
	"timeoutMs"?: number;
	/** Wait up to this long for a responder's interest to reach this hub (a link still coming up) and reject with a
	 *  "no responder" error if none does, instead of publishing into nothing and waiting out the whole timeout. */
	"waitForResponderMs"?: number;
	/** Aborting rejects the call with `signal.reason` and tells the responder, whose handler sees its own signal
	 *  abort (see `serve`) — so a long-running call can stop work nobody will read. */
	"signal"?: AbortSignal;
	/** What the responder says of how it's going, before its reply (ServeContext's `progress`). */
	"onProgress"?: (said: unknown) => void;
}

export interface RpcClient {
	/** Call `name` on whatever hub serves it and await the reply. Rejects (an RpcError, its `code` saying why) on timeout,
	 *  a served error, or no responder; on abort, with the signal's reason. If nothing serves `name`, the request goes
	 *  nowhere and the call times out (see `waitForResponderMs`). */
	"request": (name: string, args?: unknown, options?: RpcRequestOptions) => Promise<unknown>;
	/** Stop listening for replies, and reject the calls still waiting on one. */
	"dispose": () => void;
}

/** `promise`, or `signal.reason` as soon as `signal` aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (signal === undefined) {
		return promise;
	}

	return new Promise((resolve, reject) => {
		const onAbort = (): void => { reject(signal.reason); };

		signal.addEventListener("abort", onAbort, { "once": true });
		promise.then(resolve, reject).finally(() => { signal.removeEventListener("abort", onAbort); });
	});
}

// One request from a client made for it, and disposed once it's answered: for a caller that asks now and then, so no
// client is left subscribed to replies after it.
export async function requestOnce(hub: Hub, name: string, args?: unknown, options?: RpcRequestOptions): Promise<unknown> {
	const rpc = createRpcClient(hub);

	try {
		return await rpc.request(name, args, options);
	} finally {
		rpc.dispose();
	}
}

/** Make a request client on `hub`. Subscribes the reply channel immediately, so by the time a responder links in
 *  it already knows this hub wants its replies (the `hello` re-advertise carries it) — the call itself never races
 *  interest. One client per hub is plenty; each call is correlated by id. */
export function createRpcClient(hub: Hub): RpcClient {
	const pending = new Map<string, Pending>();

	function onReply(data: unknown): void {
		if (!isRpcReply(data)) {
			return;
		}

		const entry = pending.get(data.id);

		if (entry === undefined) {
			return;
		}

		if ("progress" in data) {
			entry.onProgress?.(data.progress);

			return;
		}

		pending.delete(data.id);
		entry.cleanup?.();

		if (data.error !== undefined) {
			entry.reject(new RpcError("served", data.error));
		} else {
			entry.resolve(data.result);
		}
	}

	// Replies come to our own id (serve replies to the call's `from`).
	const unsubscribe = hub.subscribe(RPC_REPLY + "." + hub.id, onReply);

	return {
		"request": async (name, args, options = {}) => {
			const { signal } = options;

			signal?.throwIfAborted();

			const traced = hub.rpcTracer?.call(name);

			try {
				if (options.waitForResponderMs !== undefined && !(await raceAbort(hub.whenInterested(RPC_CALL + "." + name, options.waitForResponderMs), signal))) {
					throw new RpcError("no-responder", `rpc "${name}": no responder within ${options.waitForResponderMs}ms`);
				}

				const result = await call(name, args, options, traced?.traceContext);

				traced?.end();

				return result;
			} catch (error) {
				traced?.end(error instanceof Error
					? error.message
					: String(error));

				throw error;
			}
		},
		"dispose": () => {
			unsubscribe();

			for (const [id, entry] of pending) {
				pending.delete(id);
				entry.cleanup?.();
				entry.reject(new RpcError("disposed", "rpc client disposed"));
			}
		}
	};

	function call(name: string, args: unknown, { timeoutMs = 15000, signal, onProgress }: RpcRequestOptions, traceContext?: Envelope["traceContext"]): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
			const entry: Pending = { "resolve": resolve, "reject": reject, "onProgress": onProgress };
			// (the caller gives up, by its signal or its timeout, and the responder is told, so its work stops too)
			const cancel = (reason: unknown): void => {
				pending.delete(id);
				entry.cleanup?.();
				hub.publish(RPC_CALL + "." + name, {
					"id": id,
					"replyTo": hub.id,
					"cancel": true
				} satisfies RpcCall);
				reject(reason);
			};

			const onAbort = (): void => {
				cancel(signal.reason);
			};

			if (Number.isFinite(timeoutMs)) {
				entry.timer = setTimeout(() => {
					cancel(new RpcError("timeout", `rpc "${name}" timed out after ${timeoutMs}ms (no responder?)`));
				}, timeoutMs);
			}

			entry.cleanup = () => {
				clearTimeout(entry.timer);
				signal?.removeEventListener("abort", onAbort);
			};

			signal?.addEventListener("abort", onAbort, { "once": true });
			pending.set(id, entry);
			hub.publish(RPC_CALL + "." + name, {
				"id": id,
				"replyTo": hub.id,
				"args": args,
				...onProgress !== undefined && { "progress": true }
			} satisfies RpcCall, traceContext === undefined
				? {}
				: { "traceContext": traceContext });
		});
	}
}

/** Serve request `name` on `hub`: run `handler` for each call and publish its result (or error) back to the
 *  caller. Returns an unsubscribe. The handler's return value must be structured-clonable / JSON-safe (it may
 *  cross a WebSocket). This is how a browser tab HOSTS a tool — `serve(hub, "page_eval", …)`. The handler's
 *  `signal` aborts when the caller cancels; a cancelled call sends no reply (the caller has already moved on). */
export interface ServeContext {
	/** Aborts when the caller cancels. */
	"signal": AbortSignal;
	/** Says how it's going to a caller that listens (`onProgress`), until the call is answered. */
	"progress": (said: unknown) => void;
	/** The caller's hub id, as it claims it. */
	"from"?: string;
	/** The adjacent link the call arrived on (undefined for a call made on this hub). */
	"link"?: LinkInfo;
}

// Whether `name` is served anywhere this hub reaches now, so a request would find its responder without waiting.
export function serving(hub: Hub, name: string): boolean {
	return hub.interested(RPC_CALL + "." + name);
}

export function serve(hub: Hub, name: string, handler: (args: unknown, context: ServeContext) => unknown): () => void {
	// In-flight calls by caller + id, so a cancel finds its call's controller.
	const inFlight = new Map<string, AbortController>();

	return hub.subscribe(RPC_CALL + "." + name, (data, envelope, origin) => {
		if (!isRpcCall(data)) {
			return;
		}

		// Reply to the caller's `from`, where its client listens. (`replyTo` for a caller without a `from`.)
		const { id, args } = data;
		const replyTo = envelope.from ?? data.replyTo;
		const key = replyTo + " " + id;

		if (!isId(replyTo)) {
			return; // nowhere a reply could go
		}

		if (data.cancel === true) {
			inFlight.get(key)?.abort();

			return;
		}

		const controller = new AbortController();
		const traced = hub.rpcTracer?.serve(name, envelope.traceContext, envelope.from);

		inFlight.set(key, controller);

		const progress = (said: unknown): void => {
			if (data.progress === true && inFlight.get(key) === controller && !controller.signal.aborted) {
				hub.publish(RPC_REPLY + "." + replyTo, { "id": id, "progress": said } satisfies RpcReply);
			}
		};

		void (async () => {
			try {
				const result = await handler(args, {
					"signal": controller.signal,
					"progress": progress,
					"from": envelope.from,
					"link": origin.link
				});

				traced?.end();

				if (!controller.signal.aborted) {
					hub.publish(RPC_REPLY + "." + replyTo, { "id": id, "result": result } satisfies RpcReply);
				}
			} catch (error) {
				traced?.end(error instanceof Error
					? error.message
					: String(error));

				if (!controller.signal.aborted) {
					hub.publish(RPC_REPLY + "." + replyTo, {
						"id": id,
						"error": error instanceof Error
							? error.message
							: String(error)
					} satisfies RpcReply);
				}
			} finally {
				inFlight.delete(key);
			}
		})();
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	async function flush(): Promise<void> {
		for (let turn = 0; turn < 20; turn++) {
			await new Promise(function(resolve) {
				setTimeout(resolve, 0);
			});
		}
	}

	function faults(hub: ReturnType<typeof createHub>): { "kind": string; "detail": string }[] {
		const seen: { "kind": string; "detail": string }[] = [];

		hub.tap((event) => {
			if (event.type === "fault") {
				seen.push({ "kind": event.kind, "detail": event.detail });
			}
		});

		return seen;
	}

	function interestOf(hub: ReturnType<typeof createHub>, index = 0): string[] {
		return hub.inspect().links[index]?.remoteInterest ?? [];
	}

	// subject matching
	assert.ok(matches("a.b", "a.b"));
	assert.ok(matches("a.*", "a.b"));
	assert.ok(matches("a.>", "a.b.c"));
	assert.ok(!matches("a.*", "a.b.c"));
	assert.ok(!matches("a.b", "a.c"));
	assert.ok(!matches("a.>", "a")); // `>` needs at least one more token

	// local publish reaches local subscribers
	{
		const hub = createHub({ "id": "solo" });
		const seen: unknown[] = [];

		hub.subscribe("render.mutation", function(data) {
			seen.push(data);
		});
		hub.subscribe("render.>", function(data) {
			seen.push(["wild", data]);
		});
		hub.publish("render.mutation", 1);
		hub.publish("render.other", 2);

		assert.deepEqual(seen, [
			1,
			["wild", 1],
			["wild", 2]
		]);
	}

	// linked hubs federate a subscribed subject in both directions
	{
		const [endA, endB] = pipe();
		const root = createHub({ "id": "root" });
		const pod = createHub({ "id": "pod" });

		root.link(endA);
		pod.link(endB);

		const atPod: unknown[] = [];
		const atRoot: unknown[] = [];

		pod.subscribe("cmd.run", function(data) {
			atPod.push(data);
		});
		root.subscribe("peer.pod", function(data) {
			atRoot.push(data);
		});

		await flush(); // interest propagates across the link

		root.publish("cmd.run", "go");
		pod.publish("peer.pod", "ack");

		await flush();

		assert.deepEqual(atPod, ["go"]);
		assert.deepEqual(atRoot, ["ack"]);
	}

	// local traffic stays local — an unsubscribed subject never crosses the link
	{
		const [endA, endB] = pipe();
		const root = createHub({ "id": "root" });
		const pod = createHub({ "id": "pod" });

		root.link(endA);
		pod.link(endB);

		// The far side only wants `cmd.run`; it must never receive pod-local chatter.
		const atRoot: unknown[] = [];

		root.subscribe("cmd.run", function(data) {
			atRoot.push(data);
		});

		await flush();

		let crossed = false;

		root.subscribe("pod.internal", function() {
			crossed = true;
		}); // subscribed AFTER interest settled; still shouldn't arrive from a pre-existing publish
		pod.publish("pod.internal", "secret");

		await flush();

		assert.equal(crossed, false);
		assert.deepEqual(atRoot, []);
	}

	// request/reply across a link: relay calls a tool the far hub serves
	{
		const [endA, endB] = pipe();
		const relay = createHub({ "id": "relay" });
		const tab = createHub({ "id": "tab" });

		relay.link(endA);
		tab.link(endB);

		// The "tab" hosts a tool; the "relay" (what an MCP server would be) calls it and awaits the answer.
		serve(tab, "add", (args) => {
			const { x, y } = args as { "x": number; "y": number };

			return x + y;
		});
		serve(tab, "boom", function() {
			throw new Error("nope");
		});

		const rpc = createRpcClient(relay);

		await flush(); // reply-channel + serve interest propagate across the link before the first call

		assert.equal(await rpc.request("add", { "x": 2, "y": 3 }), 5);

		await assert.rejects(rpc.request("boom"), /nope/u); // served errors surface as a rejection
	}

	// a failed call says why in its code — no responder, a served error, a disposed client
	{
		const [up, down] = pipe();
		const server = createHub({ "id": "server" });
		const caller = createHub({ "id": "caller" });
		const rpc = createRpcClient(caller);

		await assert.rejects(rpc.request("tool", {}, { "waitForResponderMs": 20 }), (error: RpcError) => error.code === "no-responder" && error.name === "RpcError");
		serve(server, "tool", function() {
			throw new Error("nope");
		});
		assert.equal(serving(caller, "tool"), false);
		await Promise.all([server.link(up).ready, caller.link(down).ready]);
		assert.equal(serving(caller, "tool"), true);
		await assert.rejects(rpc.request("tool", {}, { "timeoutMs": 1000 }), { "code": "served", "message": "nope" });

		// (one that times out tells its responder, whose signal aborts)
		let stopped = false;

		serve(server, "slow", async function(_args, { signal }) {
			await new Promise(function(resolve) {
				signal.addEventListener("abort", resolve);
			});
			stopped = true;
		});
		await assert.rejects(rpc.request("slow", {}, { "timeoutMs": 50, "waitForResponderMs": 1000 }), { "code": "timeout" });
		await flush();
		assert.equal(stopped, true);

		// (one that says how it's going is heard before its answer, by a caller that listens)
		const heard: unknown[] = [];

		serve(server, "steps", async function(_args, { progress }) {
			progress("1 of 2");
			await flush();
			progress("2 of 2");

			return "done";
		});
		assert.equal(await rpc.request("steps", {}, {
			"timeoutMs": 1000,
			"waitForResponderMs": 1000,
			"onProgress": (said) => { heard.push(said); }
		}), "done");
		assert.deepEqual(heard, ["1 of 2", "2 of 2"]);
		assert.equal(await rpc.request("steps", {}, { "timeoutMs": 1000 }), "done");

		const waiting = createRpcClient(caller);
		const call = waiting.request("never", {}, { "timeoutMs": 60_000 });

		waiting.dispose();
		await assert.rejects(call, { "code": "disposed" });
	}

	// non-transit links: a hub above several trees reaches each, but never joins them
	{
		const center = createHub({ "id": "center" });
		const tabA = createHub({ "id": "tab-a" });
		const tabB = createHub({ "id": "tab-b" });
		const [a1, a2] = pipe();
		const [b1, b2] = pipe();

		center.link(a1, { "transit": false });
		tabA.link(a2);
		center.link(b1, { "transit": false });
		tabB.link(b2);

		const inB: unknown[] = [];
		const inCenter: unknown[] = [];

		serve(tabB, "tool", () => "from tab B");
		tabB.subscribe("event", function(data) {
			inB.push(data);
		});
		center.subscribe("event", function(data) {
			inCenter.push(data);
		});
		await flush();

		// Tab A can't reach tab B — not its tool (a request in one tab isn't answered by another), not its events.
		assert.ok(!tabA.interested("$rpc.call.tool"));
		await assert.rejects(createRpcClient(tabA).request("tool", {}, { "waitForResponderMs": 50 }), /no responder/u);
		tabA.publish("event", 1);
		await flush();
		assert.deepEqual(inB, []);
		assert.deepEqual(inCenter, [1]); // …but the center still hears it

		// The center reaches tab B.
		assert.equal(await createRpcClient(center).request("tool", {}, { "timeoutMs": 1000 }), "from tab B");
	}

	// a link of named requests carries those and their replies, and nothing else, even between hubs of the same id
	{
		const lender = createHub({ "id": "workbench" });
		const borrower = createHub({ "id": "workbench" });
		const below = createHub({ "id": "below" });
		const [a, b] = pipe();
		const [c, d] = pipe();
		const crossed: string[] = [];
		const [lends, borrows] = [createRpcClient(lender), createRpcClient(borrower)];

		serve(lender, "lint", (text, { progress }) => {
			progress("half");

			return `lender's ${String(text)}`;
		});
		serve(lender, "files.write", () => "lender's");
		serve(borrower, "files.write", () => "borrower's");
		serve(lender, "files.read", () => "lender's");
		serve(lender, "waits", async (_args, { signal }) => new Promise(function(_resolve, reject) {
			signal.addEventListener("abort", function() {
				crossed.push("cancelled");
				reject(new Error("cancelled"));
			});
		}));
		borrower.subscribe("event", function() {
			crossed.push("event");
		});
		lender.tap(function(event) {
			if (event.type === "send" && "subject" in event.frame && !("hub" in event.frame)) {
				crossed.push(event.frame.subject);
			}
		});
		await Promise.all([
			lender.link(a, { "requests": ["lint", "waits"], "transit": false }).ready,
			borrower.link(b, { "requests": ["lint", "waits"] }).ready,
			borrower.link(c).ready,
			below.link(d).ready
		]);

		const said: unknown[] = [];

		assert.equal(await borrows.request("lint", "a", { "onProgress": (each) => said.push(each) }), "lender's a");
		assert.equal(await createRpcClient(below).request("lint", "b"), "lender's b");
		assert.deepEqual(said, ["half"]);
		assert.deepEqual(crossed, ["$rpc.reply.workbench", "$rpc.reply.workbench", "$rpc.reply.below"]);

		// Each answers its own, a request it isn't named for finds nobody, and neither hears the other's events or replies.
		crossed.length = 0;
		assert.equal(await borrows.request("files.write"), "borrower's");
		assert.equal(await lends.request("files.write"), "lender's");
		await assert.rejects(borrows.request("files.read", {}, { "waitForResponderMs": 50 }), { "code": "no-responder" });
		lender.publish("event");
		await flush();
		assert.deepEqual(crossed, []);

		await assert.rejects(borrows.request("waits", {}, { "timeoutMs": 50 }), { "code": "timeout" });
		await flush();
		assert.deepEqual(crossed, ["cancelled"]);
	}

	// one that names topics too carries those both ways, and still no other
	{
		const outer = createHub({ "id": "workbench" });
		const inner = createHub({ "id": "workbench" });
		const [a, b] = pipe();
		const heard: string[] = [];

		for (const [name, hub] of Object.entries({ "outer": outer, "inner": inner })) {
			for (const topic of ["changed", "event"]) {
				hub.subscribe(topic, (data, _envelope, { link }) => heard.push(`${name}: ${String(data)}${link === undefined ? "" : ", from the other"}`));
			}
		}

		await Promise.all([a, b].map(async (end, index) => [outer, inner][index].link(end, { "requests": ["files"], "topics": ["changed"] }).ready));
		outer.publish("changed", "by outer");
		inner.publish("changed", "by inner");
		outer.publish("event", "outer's");
		await flush();
		assert.deepEqual(heard.sort(), ["inner: by inner", "inner: by outer, from the other", "outer: by inner, from the other", "outer: by outer", "outer: outer's"]);
	}

	// one end names them, the other doesn't: what isn't named still doesn't cross
	{
		const lender = createHub({ "id": "lender" });
		const other = createHub({ "id": "other" });
		const [a, b] = pipe();
		const heard: unknown[] = [];

		serve(lender, "lint", () => "linted");
		serve(lender, "files.write", () => heard.push("written"));
		lender.subscribe("event", (data) => heard.push(data));
		await Promise.all([lender.link(a, { "requests": ["lint"] }).ready, other.link(b).ready]);

		assert.equal(await createRpcClient(other).request("lint"), "linted");
		assert.ok(!other.interested("event"));
		b.send({ "\0hub": { "subject": "$rpc.call.files.write", "data": { "id": "1", "replyTo": "other" }, "from": "other" } });
		b.send({ "\0hub": { "subject": "event", "data": 1, "from": "other" } });
		await flush();
		assert.deepEqual(heard, []);
	}

	// a multi-homed leaf: a ring through a hub whose links are all non-transit carries nothing round — the leaf hears each tree once
	{
		// A game's host tab: page → referee → client → instance → page. The client is in two trees (the referee's, its tab's).
		const page = createHub({ "id": "page" });
		const referee = createHub({ "id": "referee" });
		const client = createHub({ "id": "client" });
		const instance = createHub({ "id": "instance" });
		const wire = (x: ReturnType<typeof createHub>, y: ReturnType<typeof createHub>, yOptions = {}): void => {
			const [endA, endB] = pipe();

			x.link(endA);
			y.link(endB, yOptions);
		};

		wire(page, referee);
		wire(referee, client, { "transit": false });
		wire(instance, client, { "transit": false });
		wire(page, instance);

		const heard = new Map<string, string[]>();
		const sorted = (id: string): string[] => [
			...heard.get(id)
		].sort((x, y) => x.localeCompare(y));

		for (const hub of [page, referee, client, instance]) {
			heard.set(hub.id, []);
			hub.subscribe("game.>", function(data) {
				heard.get(hub.id).push(data as string);
			});
		}

		await flush();

		for (const hub of [page, referee, instance]) {
			hub.publish("game.tick", hub.id);
		}

		await flush();
		await flush();
		for (const id of ["page", "referee", "instance"]) {
			assert.deepEqual(sorted(id), ["instance", "page", "referee"], `${id}: each once — nothing came back round`);
		}

		assert.deepEqual(sorted("client"), [
			"instance",
			"instance",
			"page",
			"page",
			"referee",
			"referee"
		], "once along each tree it's in");
		client.publish("game.tick", "client");
		await flush();
		await flush();
		assert.deepEqual(heard.get("page").filter((from) => from === "client"), ["client", "client"], "and what it says reaches the ring along each of its links");
	}

	// a throwing handler doesn't stop the other handlers, or the message going on across links
	{
		const errors: unknown[] = [];
		const [endA, endB] = pipe();
		const root = createHub({
			"id": "root",
			"onError": function(error) {
				errors.push(error);
			}
		});
		const pod = createHub({ "id": "pod" });
		const seen: string[] = [];
		const reported = faults(root);

		root.subscribe("x", function() {
			throw new Error("handler bug");
		});
		root.subscribe("x", function() {
			seen.push("root");
		});
		pod.subscribe("x", function() {
			seen.push("pod");
		});
		await Promise.all([root.link(endA).ready, pod.link(endB).ready]);

		assert.doesNotThrow(function() {
			root.publish("x");
		});
		await flush();

		assert.deepEqual(seen, ["root", "pod"]);
		assert.equal((errors[0] as Error).message, "handler bug");
		assert.equal(reported[0]?.kind, "handler");
	}

	// a frame the transport can't send is dropped — the publisher isn't thrown at, and the link carries on
	{
		const [endA, endB] = pipe();
		const fussy: Transport = {
			...endA,
			"send": (message) => {
				if ((message as Record<string, { "data"?: unknown } | undefined>)["\0hub"]?.data === "unclonable") {
					throw new Error("DataCloneError");
				}

				endA.send(message);
			}
		};
		const root = createHub({ "id": "root" });
		const pod = createHub({ "id": "pod" });
		const seen: unknown[] = [];
		const reported = faults(root);

		pod.subscribe("x", function(data) {
			seen.push(data);
		});
		await Promise.all([root.link(fussy).ready, pod.link(endB).ready]);

		assert.doesNotThrow(function() {
			root.publish("x", "unclonable");
		});
		root.publish("x", "fine");
		await flush();

		assert.deepEqual(seen, ["fine"]);
		assert.equal(reported[0]?.kind, "send");
		assert.equal(root.inspect().links.length, 1);
	}

	// subjects, patterns and ids are validated: thrown at locally, dropped from a peer
	{
		const hub = createHub({ "id": "hub" });

		assert.ok(!matches("a.>.c", "a.b.c"), "`>` only ends a pattern");
		assert.throws(() => hub.subscribe("a..b", () => undefined), TypeError);
		assert.throws(() => hub.subscribe("a.>.b", () => undefined), TypeError);
		assert.throws(() => hub.subscribe("", () => undefined), TypeError);
		assert.throws(function() {
			hub.publish("a.*");
		}, TypeError);
		assert.throws(function() {
			hub.publish("a.b.");
		}, TypeError);
		assert.throws(() => createHub({ "id": "has.a.dot" }), TypeError);

		// From a peer: raw frames, as a hostile or buggy hub might send them.
		const [endA, endB] = pipe();
		const seen: unknown[] = [];
		const reported = faults(hub);

		hub.subscribe(">", function(data) {
			seen.push(data);
		});
		hub.link(endA);
		endB.listen(() => undefined);
		endB.send({
			"\0hub": { "hub": "hello", "id": "bad.id" }
		});
		endB.send({
			"\0hub": { "hub": "sub", "subject": "a.>.b" }
		});
		endB.send({
			"\0hub": { "subject": "a..b", "data": "bad" }
		});
		endB.send({
			"\0hub": { "subject": "a.*", "data": "wild" }
		});
		endB.send({
			"\0hub": { "subject": "ok", "data": "good" }
		});
		await flush();

		assert.deepEqual(seen, ["good"]);
		assert.equal(hub.inspect().links[0]?.peerId, undefined, "an invalid id is no name");
		assert.deepEqual(interestOf(hub), []);
		assert.equal(reported.filter((fault) => fault.kind === "frame").length, 4);
	}

	// a link whose transport closes is unlinked at both ends
	{
		const [endA, endB] = pipe();
		const root = createHub({ "id": "root" });
		const pod = createHub({ "id": "pod" });
		const reported = faults(root);

		pod.subscribe("x", () => undefined);
		await Promise.all([root.link(endA).ready, pod.link(endB).ready]);
		assert.equal(root.interested("x"), true);

		endA.close();
		await flush();

		assert.equal(root.inspect().links.length, 0);
		assert.equal(pod.inspect().links.length, 0);
		assert.equal(root.interested("x"), false, "a closed link's interest goes with it");
		assert.equal(reported[0]?.kind, "closed");
	}

	// a peer that restarts on the same transport leaves no ghost interest behind
	{
		const [endA, endB] = pipe();
		const root = createHub({ "id": "root" });
		const before = createHub({ "id": "frame" });

		before.subscribe("old", () => undefined);
		const unlinkBefore = before.link(endB);

		await Promise.all([root.link(endA).ready, unlinkBefore.ready]);
		assert.equal(root.interested("old"), true);

		// The frame reloads: its hub is gone without a word, and a new one links the same transport.
		unlinkBefore();
		const after = createHub({ "id": "frame" });

		after.subscribe("new", () => undefined);
		await after.link(endB).ready;
		await flush();

		assert.equal(root.interested("new"), true);
		assert.equal(root.interested("old"), false, "the old page's interest went with it");
	}
}
