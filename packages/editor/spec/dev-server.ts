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
	const rpc = createRpcClient(hub);
	// (answered once the server has served a while, and left running)
	const served = rpc.request("terminal.run", { "line": `cd /workspace/${folder} && npm run dev` }, { "timeoutMs": Infinity, "waitForResponderMs": 10_000, "signal": stopping.signal }) as Promise<{ "output"?: string; "serving"?: { "run": string } }>;

	try {
		const url = await Promise.race([
			ready.promise,
			served.then(async function({ output, serving }) {
				if (serving !== undefined) {
					return ready.promise;
				}

				throw new Error(`${folder}'s dev server ended before it was ready: ${output ?? ""}`);
			})
		]);

		return {
			"url": url,
			"stop": async function() {
				stopping.abort();

				const answered = await served.catch(() => undefined);

				if (answered?.serving !== undefined) {
					await rpc.request("runs.stop", { "id": answered.serving.run });
				}
			}
		};
	} finally {
		unready();
	}
}
