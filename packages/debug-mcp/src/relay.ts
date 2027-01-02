/**
 * An agent session whose debug-mcp didn't get the port (NEXT.md item 2, *Working in it*: one session a machine drove the
 * editor, and a second had no tools, nothing saying why). Its stdio is relayed, message for message, to the MCP the
 * port's debug-mcp serves over a WebSocket (sessions.ts): the same tools, tabs and records. When that one goes (its
 * session ended), this one takes the port itself, or relays to whichever did: its client's `initialize`, if it opened with
 * one, and the streams it holds open are asked again of the new one, and its client is told the tools may have changed. A
 * call that was waiting on the old one fails, saying so, rather than run twice. A port another program holds is said in
 * the session's instructions, which its agent reads.
 */
import type { JSONRPCMessage, JSONRPCRequest, Transport } from "@modelcontextprotocol/server";
import type { DebugMcp } from "./server";
import * as fs from "@brianjenkins94/util/fs";
import { LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { InMemoryTransport, isInitializeRequest, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as path from "node:path";
import { WebSocket } from "ws";
import { serveAgent } from "./mcp";
import { createDebugMcp } from "./server";
import { HERE, MCP_PATH } from "./sessions";
import { socketTransport } from "./socket-transport";

/** The requests that are answered only as they end: what each opens goes on until then. */
const STREAMS = new Set(["events/stream", "subscriptions/listen"]);
/** Where a message of a stream's says which one: the id of the request that opened it. */
const STREAM_ID = "io.modelcontextprotocol/subscriptionId";

/** Where a session's messages go: the port's debug-mcp over a WebSocket, this process's own once it holds the port, or, the port
 *  another program's, a server with nothing but instructions saying so. */
export interface Upstream {
	"transport": Transport;
	"kind": "relayed" | "own" | "none";
	/** Whether it can still answer. */
	"alive": () => boolean;
}

/** How many times the port is looked at, taken or relayed to, before the session is told another program has it. */
const TRIES = 5;
const TRY_MS = 200;
/** How long `initialize`, asked again of a new upstream, may take. */
const REINIT_MS = 10_000;
const PROBE_MS = 2000;

const pause = async (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** What's on `port`: a debug-mcp, nothing listening, or another program. */
async function onPort(port: number): Promise<"debug-mcp" | "nothing" | "other"> {
	try {
		const response = await fetch(`http://localhost:${String(port)}${MCP_PATH}`, {
			"signal": AbortSignal.timeout(PROBE_MS)
		});
		const said = await response.json().catch(() => undefined) as Partial<typeof HERE> | undefined;

		return said?.server === HERE.server && said.over === HERE.over
			? "debug-mcp"
			: "other";
	} catch (error) {
		// (refused, on either of localhost's addresses: nothing listening; anything else — a timeout — something that is)
		return JSON.stringify((error as { "cause"?: unknown }).cause ?? {}, ["code", "errors"]).includes("ECONNREFUSED")
			? "nothing"
			: "other";
	}
}

export interface Port {
	/** The port, taken by a debug-mcp of this process's own: undefined when something has it. */
	"take": () => Promise<DebugMcp | undefined>;
	/** An upstream for a session: this process's debug-mcp if it holds the port, else whichever does. */
	"connect": () => Promise<Upstream>;
	/** This process's debug-mcp, once it has taken the port. */
	"owned": () => DebugMcp | undefined;
}

/** Where each tool's use is kept: DEBUG_MCP_USAGE_FILE (`none`, nowhere), else where silo keeps what's this machine's, in
 *  the repository it was started in (its root's .silo/local), else the folder itself. What the person asks is beside it. */
function files(): { "usageFile"?: string; "questionsFile"?: string } {
	const asked = process.env["DEBUG_MCP_USAGE_FILE"] ?? "";

	if (asked === "none") {
		return {};
	}

	const git = fs.closest(process.cwd(), ".git");
	const usageFile = asked === ""
		? path.join(git === undefined ? process.cwd() : path.dirname(git), LOCAL_DIR, "agent-tools.json")
		: path.resolve(asked);

	return { "usageFile": usageFile, "questionsFile": path.join(path.dirname(usageFile), "questions.db") };
}

/** `port`, for a session to be served on: taken, or relayed to. */
export function portOf(port: number): Port {
	let owned: DebugMcp | undefined;

	const take = async (): Promise<DebugMcp | undefined> => {
		if (owned !== undefined) {
			return owned;
		}

		const debugMcp = createDebugMcp({ "port": port, ...files() });

		try {
			await debugMcp.whenListening;
		} catch (error) {
			await debugMcp.close().catch(() => undefined);

			if ((error as { "code"?: string }).code === "EADDRINUSE") {
				return undefined;
			}

			throw error;
		}

		owned = debugMcp;

		return owned;
	};

	return {
		"take": take,
		"owned": () => owned,
		"connect": async () => {
			for (let tries = 1; ; tries += 1) {
				const own = await take();

				if (own !== undefined) {
					const [ours, theirs] = InMemoryTransport.createLinkedPair();

					serveAgent(own, theirs);

					return {
						"transport": ours,
						"kind": "own",
						"alive": () => true
					};
				}

				const there = await onPort(port);

				if (there === "debug-mcp") {
					const socket = new WebSocket(`ws://localhost:${String(port)}${MCP_PATH}`);

					return {
						"transport": socketTransport(socket),
						"kind": "relayed",
						"alive": () => socket.readyState === WebSocket.OPEN
					};
				}

				if (there === "other" || tries === TRIES) {
					const [ours, theirs] = InMemoryTransport.createLinkedPair();

					serveStdio(() => new McpServer({ "name": "debug-mcp", "version": "0.0.0" }, { "instructions": `debug-mcp has none of the editor's tools in this session: port ${String(port)} is held by a program that isn't a debug-mcp this new (an older checkout's, or another program), so this one couldn't take it or relay to it. Free the port (\`lsof -ti :${String(port)}\` says what has it) and reconnect this MCP server.` }), { "transport": theirs });

					return {
						"transport": ours,
						"kind": "none",
						"alive": () => true
					};
				}

				// (nothing there: the debug-mcp that had it just went — take it)
				await pause(TRY_MS);
			}
		}
	};
}

export interface Relay {
	"close": () => Promise<void>;
}

/** `client`'s messages to an upstream from `connect`, and back; a new one when it goes. Starts `client`. */
export async function relay(client: Transport, connect: () => Promise<Upstream>, say: (line: string) => void = (line) => { console.error(line); }): Promise<Relay> {
	let upstream: Upstream | undefined;
	let initialize: JSONRPCRequest | undefined;
	let initialized = false;
	/** The streams the client holds open, by the request that opened each. */
	const streams = new Map<number | string, JSONRPCRequest>();
	/** The client's other requests the upstream hasn't answered. */
	const waiting = new Set<number | string>();
	/** Those still being sent: one whose send fails is sent again to the next upstream, not refused. */
	const sending = new Set<number | string>();
	let replays = 0;
	let queue = Promise.resolve();
	let closed = false;

	const refuse = async (id: number | string, why: string): Promise<void> => {
		await client.send({
			"jsonrpc": "2.0",
			"id": id,
			"error": { "code": -32_603, "message": why }
		}).catch(() => undefined);
	};

	const attach = async (): Promise<Upstream> => {
		const next = await connect();
		const replayId = `debug-mcp-relay-${String(replays += 1)}`;
		let reinit: ((message: JSONRPCMessage) => void) | undefined;

		next.transport.onmessage = (message) => {
			if ("id" in message && message.id === replayId) {
				reinit?.(message);

				return;
			}

			if ("id" in message && message.id !== undefined && ("result" in message || "error" in message)) {
				waiting.delete(message.id);
				streams.delete(message.id);
			}

			void client.send(message).catch(() => undefined);
		};

		next.transport.onerror = (error) => {
			if (!next.alive()) {
				lose(next, error.message);
			}
		};

		next.transport.onclose = () => { lose(next, "it closed"); };
		await next.transport.start();
		say(`[debug-mcp] ${next.kind === "own"
			? "took the port"
			: next.kind === "relayed"
				? "relaying to the debug-mcp on the port"
				: "the port is another program's: no tools"}`);

		// (a later one: its client initialized with the one before)
		if (initialize !== undefined) {
			const answer = await new Promise<JSONRPCMessage>((resolve, reject) => {
				reinit = resolve;
				setTimeout(() => { reject(new Error("no answer to initialize")); }, REINIT_MS).unref();
				next.transport.send({ ...initialize!, "id": replayId }).catch(reject);
			});

			if (!("result" in answer)) {
				throw new Error(`initialize, asked again, failed: ${JSON.stringify(answer)}`);
			}

			if (initialized) {
				await next.transport.send({ "jsonrpc": "2.0", "method": "notifications/initialized" });
			}

			await client.send({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" }).catch(() => undefined);
		}

		for (const [id, opening] of streams) {
			await next.transport.send(opening);

			if (opening.method === "subscriptions/listen") {
				await client.send({
					"jsonrpc": "2.0",
					"method": "notifications/tools/list_changed",
					"params": {
						"_meta": { [STREAM_ID]: id }
					}
				}).catch(() => undefined);
			}
		}

		upstream = next;

		return next;
	};

	/** `gone` is gone: what waited on it fails, and another is found at once (its tabs and the port want an owner). */
	function lose(gone: Upstream, why: string): void {
		if (upstream !== gone || closed) {
			return;
		}

		upstream = undefined;
		say(`[debug-mcp] lost its upstream (${why})`);

		for (const id of waiting) {
			if (!sending.has(id)) {
				void refuse(id, `debug-mcp's upstream went before it answered (${why}); ask again`);
				waiting.delete(id);
			}
		}
		void gone.transport.close().catch(() => undefined);
		queue = queue.then(async () => {
			if (upstream === undefined && !closed) {
				await attach().catch((error: unknown) => { say(`[debug-mcp] no upstream: ${String(error)}`); });
			}
		});
	}

	const forward = async (message: JSONRPCMessage): Promise<void> => {
		const request = "method" in message && "id" in message
			? message.id
			: undefined;

		for (let attempt = 1; ; attempt += 1) {
			let to: Upstream;

			try {
				to = upstream ?? await attach();
			} catch (error) {
				if (request !== undefined) {
					await refuse(request, `debug-mcp has no upstream: ${error instanceof Error
						? error.message
						: String(error)}`);
				}

				return;
			}

			const opens = "method" in message && STREAMS.has(message.method);

			if (request !== undefined && !opens) {
				waiting.add(request);
				sending.add(request);
			}

			try {
				await to.transport.send(message);
				sending.delete(request);

				// (once it's sent: asked again of each upstream after this one)
				if (isInitializeRequest(message)) {
					initialize = message as JSONRPCRequest;
				} else if ("method" in message && message.method === "notifications/initialized") {
					initialized = true;
				} else if (opens) {
					streams.set(request, message as JSONRPCRequest);
				} else if ("method" in message && message.method === "notifications/cancelled") {
					streams.delete((message.params as { "requestId": number | string }).requestId);
				}

				return;
			} catch (error) {
				// (both at once: a loss heard between the two would refuse what's about to be sent again)
				sending.delete(request);
				waiting.delete(request);

				// (not sent, as its upstream is gone: once more, to the next)
				if (attempt === 1 && !to.alive()) {
					lose(to, error instanceof Error
						? error.message
						: String(error));
					continue;
				}

				if (request !== undefined) {
					await refuse(request, error instanceof Error
						? error.message
						: String(error));
				}

				return;
			}
		}
	};

	client.onmessage = (message) => {
		queue = queue.then(async () => forward(message)).catch(() => undefined);
	};

	await client.start();

	return {
		"close": async () => {
			closed = true;

			await upstream?.transport.close().catch(() => undefined);
		}
	};
}
