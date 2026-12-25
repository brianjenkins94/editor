import type { Hub } from "@brianjenkins94/hub";
import type { ToolResult } from "@brianjenkins94/util/mcp/tool";
import type { Choice } from "./hold";
import { serve } from "@brianjenkins94/hub";

// The agent's calls to an editor tab as the editor's agent pane shows them (shell/agent.ts): what it asked and what it got
// back, each said under its editor tab's id as it's made, as the person answers it if it's held and as it's answered, and
// the last ones for an inspector that links later. They
// carry what's in the workspace's files, so they're kept in memory alone, and said on the inspectors' own hub
// (server.ts): the records (agent.ts) have a call's name, time and size, never its contents.
export const EXCHANGE = "agent.exchange";
export const EXCHANGES = "agent.exchanges";

const KEPT = 100;
// (an answer past this is cut, and says how long it was)
const ANSWER_CHARACTERS = 200_000;

// A picture a page's tool took, among its answer's parts. (util's ToolResult has text alone)
export function isPicture(part: unknown): part is { "type": "image"; "data": string; "mimeType": string } {
	const { type, data, mimeType } = part as Record<string, unknown>;

	return type === "image" && typeof data === "string" && typeof mimeType === "string";
}

export interface Exchange {
	"id": string;
	"tool": string;
	"args": Record<string, unknown>;
	// (the editor tab it was made to)
	"tab": string;
	"started": number;
	// (if it was held: what the person chose, and how long that took)
	"choice"?: Choice;
	"waited"?: number;
	// (from when it ran, not when it was asked; and none of these while it's going)
	"ms"?: number;
	"outcome"?: "answered" | "failed";
	"answer"?: string;
	// (how long the answer was, if it's cut)
	"characters"?: number;
}

export interface Exchanges {
	"ask": (call: Pick<Exchange, "id" | "tool" | "args" | "tab">) => void;
	"choose": (id: string, choice: Choice) => void;
	"answer": (id: string, result: ToolResult) => void;
}

export function exchangesOn(hub: Hub): Exchanges {
	const kept = new Map<string, Exchange>();

	function say(exchange: Exchange): void {
		kept.set(exchange.id, exchange);

		if (kept.size > KEPT) {
			kept.delete(kept.keys().next().value);
		}

		hub.publish(EXCHANGE + "." + exchange.tab, exchange);
	}

	serve(hub, EXCHANGES, function(asked) {
		const { tab } = (asked ?? {}) as { "tab"?: string };

		return [
			...kept.values()
		].filter((exchange) => tab === undefined || exchange.tab === tab);
	});

	return {
		"ask": function(call) {
			say({
				...call,
				"started": Date.now()
			});
		},
		"choose": function(id, choice) {
			const asked = kept.get(id);

			if (asked !== undefined) {
				say({ ...asked, "choice": choice, "waited": Date.now() - asked.started });
			}
		},
		"answer": function(id, { content, isError }) {
			const asked = kept.get(id);

			// (a hundred newer calls came while it was going)
			if (asked === undefined) {
				return;
			}

			const answer = content.map((part) => (isPicture(part)
				? "(a picture)"
				: part.text)).join("\n");

			say({
				...asked,
				"ms": Date.now() - asked.started - (asked.waited ?? 0),
				"outcome": isError === true
					? "failed"
					: "answered",
				"answer": answer.slice(0, ANSWER_CHARACTERS),
				...answer.length > ANSWER_CHARACTERS
					? { "characters": answer.length }
					: {}
			});
		}
	};
}
