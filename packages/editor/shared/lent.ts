import type { Hub, RpcClient, Transport } from "@brianjenkins94/hub";
import { createRpcClient, portTransport, serve } from "@brianjenkins94/hub";

// What the page's own editor lends one opened in it, as a spec's or a preview's is, so there's one of it in the page
// (F-240). The two workbenches' hubs are linked for these requests alone, as they serve the same names. It's lent by the
// address of the code that asks, so only where both run the same.
export const BABLR = "bablr.lent";
export const ESLINT = "eslint.lent";
// (its workspace, to any editor a person has open it: workbench/workspace-fs/outer.ts)
export const FILES = "workspace.lent";

const LENDS = "editor.lends";

// (said by the editor that borrows as its page goes: a frame that's removed closes its ports without a word)
const GONE = "gone";

const ANSWERS_MS = 1000;

// Answers one editor that borrows: `gone` aborts as that one closes, and is the same one each time it asks.
export type Lends = (args: unknown, gone: AbortSignal, signal: AbortSignal) => unknown;

// (the workbench's frame is in its editor's, which is in the shell's, the page itself)
export const isPagesOwn = (): boolean => window.parent.parent === window.top;

function lenderTransport(port: MessagePort): Transport {
	return {
		...portTransport(port),
		"onClose": function(closed) {
			const heard = ({ data }: MessageEvent): void => {
				if (data === GONE) {
					closed();
				}
			};

			port.addEventListener("message", heard);

			return () => { port.removeEventListener("message", heard); };
		}
	};
}

// (it gives the links to those that borrow, by id)
export function lend(hub: Hub, address: string, lent: Record<string, Lends>, topics: string[] = []): ReadonlyMap<string, unknown> {
	const borrowers = new Map<string, AbortController>();

	if (!isPagesOwn()) {
		return borrowers;
	}

	for (const [name, answer] of Object.entries(lent)) {
		serve(hub, name, async (args, { link, signal }) => answer(args, borrowers.get(link.id).signal, signal));
	}

	window.top.addEventListener("message", function({ data, origin, ports: [port] }: MessageEvent) {
		if (origin !== location.origin || (data as Record<string, unknown> | null)?.[LENDS] !== address) {
			return;
		}

		const gone = new AbortController();
		const transport = lenderTransport(port);
		const { id } = hub.link(transport, { "requests": Object.keys(lent), "topics": topics, "transit": false });

		borrowers.set(id, gone);
		transport.onClose(function() {
			borrowers.delete(id);
			gone.abort(new Error("The editor that asked has closed."));
			port.close();
		});
	});

	return borrowers;
}

// What asks for what's lent, with its link's id, or nothing, for the page's own editor and one it lends nothing.
export async function borrow(hub: Hub, address: string, requests: string[], topics: string[] = []): Promise<{ "rpc": RpcClient; "link": string } | undefined> {
	if (isPagesOwn()) {
		return undefined;
	}

	const { port1, port2 } = new MessageChannel();
	const link = hub.link(portTransport(port1), { "requests": requests, "topics": topics, "transit": false });

	window.top.postMessage({ [LENDS]: address }, location.origin, [port2]);

	const lent = await Promise.race([
		link.ready,
		new Promise<boolean>(function(resolve) {
			setTimeout(resolve, ANSWERS_MS, false);
		})
	]);

	if (!lent) {
		link();
		port1.close();

		return undefined;
	}

	window.addEventListener("pagehide", function() {
		port1.postMessage(GONE);
	});

	return { "rpc": createRpcClient(hub), "link": link.id };
}
