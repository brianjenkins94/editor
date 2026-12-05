import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { WorkspaceChange } from "../shared/workspace-changes";
import type { NodeRunner } from "./node-runner";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { virtualUrl } from "../shared/virtual-path";
import { WORKSPACE_CHANGED } from "../shared/workspace-changes";

// (what changes under a served folder that its page doesn't load)
const UNWATCHED = /\/(?:\.git|node_modules|\.silo)(?:\/|$)/u;

interface Asked { "method"?: string; "url"?: string; "headers"?: Record<string, string>; "body"?: Uint8Array }

// A folder served on a port: almostnode's Vite dev server, reading the workspace from the disk as a program's packages
// do, and answering the tab's address for the port, which the service worker routes here. A change to a file under the
// folder goes to it from the workspace's store, which sees every worker's writes. (So it isn't started: starting it
// watches the disk, which sees only this thread's.)
export function createDevServers(hub: Hub, parent: Logger): Pick<NodeRunner, "startDevServer" | "stopDevServer" | "onDevServerUpdate" | "onDevServerClosed"> {
	const rpc = createRpcClient(hub);
	const stops = new Map<number, () => void>();

	return {
		"startDevServer": async function(port, root) {
			using span = parent.span("editor.workbench.dev-server.start", { "port": port, "path": root });
			const { ViteDevServer } = await import("almostnode/vite");

			const folder = root.replace(/\/+$/u, "");
			const server = new ViteDevServer(undefined, { "port": port, "root": folder });
			const tab = await rpc.request("virtual.tab") as string;

			server.setHMRTarget({
				"postMessage": function(message: unknown) {
					hub.publish(`preview.hmr.${String(port)}`, message);
				}
			} as unknown as Window);

			const unserve = serve(hub, `virtual.request.${tab}.${String(port)}`, async function(args) {
				const { method, url, headers = {}, body } = args as Asked;

				// (a step of a streamed body, or a cancel, which nothing served here has)
				if (method === undefined || url === undefined) {
					return {};
				}

				using answering = span.span("editor.workbench.dev-server.answer", { "method": method, "path": url });
				const response = await server.handleRequest(method, url, headers, body as never);

				answering.end({ "status": response.statusCode });

				return {
					"status": response.statusCode,
					"statusText": response.statusMessage,
					"headers": response.headers,
					"body": new Uint8Array(response.body)
				};
			});
			const unfollow = hub.subscribe(WORKSPACE_CHANGED, function(data) {
				for (const change of data as WorkspaceChange[]) {
					if (change.path.startsWith(folder + "/") && !UNWATCHED.test(change.path.slice(folder.length))) {
						server.notifyChange(change.path.slice(folder.length));
					}
				}
			});

			stops.set(port, function() {
				unfollow();
				unserve();
				server.stop();
			});

			const base = location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1);
			const url = new URL(virtualUrl(base, tab, port), location.href).href;

			hub.publish("preview.ready", { "port": port, "url": url });

			return url;
		},
		"stopDevServer": function(port) {
			hub.publish("preview.close", { "port": port });
			stops.get(port)?.();
			stops.delete(port);

			return Promise.resolve();
		},
		"onDevServerUpdate": function(port, handler) {
			return hub.subscribe(`preview.hmr.${String(port)}`, handler);
		},
		"onDevServerClosed": function(port, handler) {
			return hub.subscribe("preview.close", function(data) {
				if ((data as { "port"?: number }).port === port) {
					handler();
				}
			});
		}
	};
}
