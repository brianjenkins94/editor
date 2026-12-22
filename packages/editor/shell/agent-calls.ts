import type { Hub } from "@brianjenkins94/hub";
import type { Exchange } from "../../debug-mcp/src/exchanges";
import type { HeldCall } from "../../debug-mcp/src/hold";
import { createHub, requestOnce, serve, websocketTransport } from "@brianjenkins94/hub";
import { EXCHANGE, EXCHANGES } from "../../debug-mcp/src/exchanges";
import { AGENT_HOLD, INSPECTOR_PATH } from "../../debug-mcp/src/hold";

const RELINK_MS = 2000;

export interface Held { "allow": boolean; "step"?: true }

export interface AgentCalls {
	"holding": boolean;
	// The tab whose calls these are: another, once the editor's page has reloaded.
	"tab": string;
}

interface Hears {
	"call": (exchange: Exchange) => void;
	"linked": (linked: boolean) => void;
	// While it's holding, asked before a call reaches the tab. `signal` aborts once nothing waits for the answer.
	"held": (call: HeldCall, signal: AbortSignal) => Promise<Held>;
}

// The agent's calls to a tab, from the debug-mcp at `url`: each as it's asked, as it's chosen and as it's answered, and
// the last ones as this links. It links by itself, not through the shell's hub, which every context in the tab is on.
export function agentCalls(url: string, tab: string, hears: Hears): AgentCalls {
	const hub: Hub = createHub({ "id": "agent-pane" });
	let holding = false;
	let unserve: (() => void) | undefined;
	let unsubscribe: (() => void) | undefined;
	let linked = false;

	async function recall(): Promise<void> {
		for (const exchange of await requestOnce(hub, EXCHANGES, { "tab": tab }) as Exchange[]) {
			hears.call(exchange);
		}
	}

	function listen(): void {
		unsubscribe?.();
		unsubscribe = hub.subscribe(`${EXCHANGE}.${tab}`, (exchange) => { hears.call(exchange as Exchange); });
		unserve?.();
		unserve = holding
			? serve(hub, `${AGENT_HOLD}.${tab}`, (call, { signal }) => hears.held(call as HeldCall, signal))
			: undefined;

		if (linked) {
			// (its link may close first, and it's asked again as it opens)
			void recall().catch(() => undefined);
		}
	}

	function connect(): void {
		const socket = new WebSocket(new URL(INSPECTOR_PATH, url));

		socket.addEventListener("open", async function() {
			const link = hub.link(websocketTransport(socket));

			socket.addEventListener("close", () => { link(); });

			if (await link.ready) {
				linked = true;
				hears.linked(true);
				await recall().catch(() => undefined);
			}
		});
		socket.addEventListener("close", function() {
			linked = false;
			hears.linked(false);
			setTimeout(connect, RELINK_MS);
		});
	}

	listen();
	connect();

	return {
		get "holding"() {
			return holding;
		},
		set "holding"(value) {
			holding = value;
			listen();
		},
		get "tab"() {
			return tab;
		},
		set "tab"(value) {
			tab = value;
			listen();
		}
	};
}
