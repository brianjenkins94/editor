/**
 * Every agent session on this machine, through the one debug-mcp that holds the port (NEXT.md item 2, *Working in it*:
 * one session drove the editor, and a second had no tools, nothing saying why). A second session's debug-mcp finds the
 * port taken and relays its stdio here (relay.ts), over a WebSocket at `/mcp`: a server of its own for each session, on
 * this one's store, tabs and agent spans. Only this machine's own programs reach it: from loopback, with no Origin (a
 * page never), to a Host that is this machine's name for itself. `GET /mcp` answers that this is a debug-mcp, so a relay
 * can tell one from another program on the port.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSocket } from "ws";
import type { DebugMcp } from "./server";
import { serveAgent } from "./mcp";
import { socketTransport } from "./socket-transport";

export const MCP_PATH = "/mcp";
/** What `GET /mcp` answers: a debug-mcp is here, and how it's relayed to. */
export const HERE = { "server": "debug-mcp", "over": "websocket" };

export const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const OWN_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Where the editor is served from, beside this machine.
export const EDITORS = ["https://editor.unusuallygood.dev", "https://brianjenkins94.github.io"];
/** The most a request's body may be. */
const MAX_BODY = 4 * 1024 * 1024;

export interface Sessions {
	/** Answer `request` if it's for `/mcp`; false if it isn't. */
	"handle": (request: IncomingMessage, response: ServerResponse) => boolean;
	/** Serve an agent's session over `socket` if it's for `/mcp`; false if it isn't. */
	"serve": (socket: WebSocket, request: IncomingMessage) => boolean;
	/** The sessions open now. */
	"count": () => number;
	"close": () => void;
}

// Whether `request` is from this machine, to a name that is this machine (a site whose name was pointed here sends its own).
export function isLocal(request: IncomingMessage): boolean {
	return LOOPBACK.has(request.socket.remoteAddress ?? "") && OWN_NAMES.has((request.headers.host ?? "").replace(/:\d+$/u, ""));
}

export function fromThisMachine(request: IncomingMessage): boolean {
	return request.headers.origin === undefined && isLocal(request);
}

export async function bodyOf(request: IncomingMessage): Promise<unknown> {
	let body = "";

	request.setEncoding("utf8");

	for await (const chunk of request) {
		body += chunk as string;

		if (body.length > MAX_BODY) {
			throw new Error("too large");
		}
	}

	return JSON.parse(body) as unknown;
}

export function answer(response: ServerResponse, status: number, value: unknown): void {
	response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

/** `/mcp`'s sessions, each served from `debugMcp()` (asked as each starts: the server it's part of is still being made). */
export function mcpSessions(debugMcp: () => DebugMcp): Sessions {
	const open = new Set<WebSocket>();
	const isHere = (request: IncomingMessage): boolean => new URL(request.url ?? "/", "http://localhost").pathname === MCP_PATH;

	return {
		"handle": (request, response) => {
			if (!isHere(request)) {
				return false;
			}

			if (fromThisMachine(request)) {
				answer(response, 200, HERE);
			} else {
				response.writeHead(403).end();
			}

			return true;
		},
		"serve": (socket, request) => {
			if (!isHere(request)) {
				return false;
			}

			if (!fromThisMachine(request)) {
				socket.close(1008, "not from this machine's own programs");

				return true;
			}

			// (its end is an event elsewhere — the relay going, or this debug-mcp closing — so a handle, ended on close)
			const span = debugMcp().agent.log.span("debug-mcp.sessions.session", {});

			open.add(socket);
			socket.on("close", () => {
				open.delete(socket);
				span.end({});
			});
			serveAgent(debugMcp(), socketTransport(socket), crypto.randomUUID());

			return true;
		},
		"count": () => open.size,
		"close": () => {
			for (const socket of open) {
				socket.close();
			}
		}
	};
}
