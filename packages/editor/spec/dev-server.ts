import type { Hub } from "@brianjenkins94/hub";
import { createRpcClient } from "@brianjenkins94/hub";

// A package of the workspace's served for a spec, by its `npm run dev` in a terminal, as a person serves it: its
// address, and stopping it as Ctrl-C does. Its page's modules are the workspace's, so what a test's page ran counts.
export async function serveFolder(hub: Hub, folder: string): Promise<{ "url": string; "stop": () => Promise<void> }> {
	const stopping = new AbortController();
	const ready = Promise.withResolvers<string>();
	const unready = hub.subscribe("preview.ready", (data) => {
		ready.resolve((data as { "url": string }).url);
	});
	const served = createRpcClient(hub).request("terminal.run", { "line": `cd /workspace/${folder} && npm run dev` }, { "timeoutMs": Infinity, "waitForResponderMs": 10_000, "signal": stopping.signal });

	try {
		const url = await Promise.race([
			ready.promise,
			served.then(function(ended) {
				throw new Error(`${folder}'s dev server ended before it was ready: ${(ended as { "output"?: string }).output ?? ""}`);
			})
		]);

		return {
			"url": url,
			"stop": async function() {
				stopping.abort();
				await served.catch(() => undefined);
			}
		};
	} finally {
		unready();
	}
}
