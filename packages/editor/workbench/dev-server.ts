import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { RealmAnswer } from "../shared/coverage";
import type { WorkspaceChange } from "../shared/workspace-changes";
import type { NodeRunner } from "./node-runner";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { askRealms, linesRan, onPublished, versionsOf } from "../shared/coverage";
import { preludeOf } from "../shared/evidence-runtime";
import { virtualUrl } from "../shared/virtual-path";
import { WORKSPACE_CHANGED } from "../shared/workspace-changes";
import { blobOid } from "./git-engine";
import { startRun } from "./runs";

// (what changes under a served folder that its page doesn't load)
const UNWATCHED = /\/(?:\.git|node_modules|\.silo)(?:\/|$)/u;

interface Asked { "method"?: string; "url"?: string; "headers"?: Record<string, string>; "body"?: Uint8Array }

// A module of the workspace's as its page loads it: TypeScript's emit, with a counter on each statement (F-41's
// `preview`: coverage), named by its path in the workspace, and counted in a realm whose name starts with `tag`.
async function compiled(code: string, name: string, tag: string): Promise<string> {
	const [{ "default": ts }, { instrument }] = await Promise.all([import("typescript"), import("almostnode/instrument")]);
	const version = await blobOid(code);
	const sites = instrument(name, version, "coverage");
	const output = ts.transpileModule(code, {
		"fileName": name,
		"compilerOptions": {
			"jsx": ts.JsxEmit.ReactJSX,
			"jsxImportSource": "react",
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"inlineSourceMap": true,
			"inlineSources": true,
			"esModuleInterop": true,
			"useDefineForClassFields": true
		},
		"transformers": {
			"before": [sites.before]
		}
	}).outputText;

	// (on the module's first line, so its source map's lines still hold)
	return preludeOf(name, version, sites.sites(), tag) + output;
}

// A folder served on a port: almostnode's Vite dev server, reading the workspace from the disk as a program's packages
// do, and answering the tab's address for the port, which the service worker routes here. A change to a file under the
// folder goes to it from the workspace's store, which sees every worker's writes. (So it isn't started: starting it
// watches the disk, which sees only this thread's.) Its page is a run: what the page ran, in each realm it had, is kept
// as the server stops.
export function createDevServers(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, parent: Logger): Pick<NodeRunner, "startDevServer" | "stopDevServer" | "onDevServerUpdate" | "onDevServerClosed"> {
	const rpc = createRpcClient(hub);
	const stops = new Map<number, () => Promise<void>>();

	return {
		"startDevServer": async function(port, root) {
			using span = parent.span("editor.workbench.dev-server.start", { "port": port, "path": root });
			const { ViteDevServer } = await import("almostnode/vite");
			const folder = root.replace(/\/+$/u, "");
			const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folder + "/index.html"))?.uri.path ?? folder;
			const entry = (folder + "/index.html").slice(workspace.length + 1);
			const tag = `preview-${crypto.randomUUID().slice(0, 8)}-`;
			const server = new ViteDevServer(undefined, {
				"port": port,
				"root": folder,
				"compile": async function(code, filePath) {
					return compiled(code, filePath.slice(workspace.length + 1), tag);
				}
			});
			const tab = await rpc.request("virtual.tab") as string;
			// (what the page's realms said as they went, a reload's among them)
			const went: RealmAnswer[] = [];
			const unheard = onPublished(tag, function(answer) {
				went.push(answer);
			});
			const run = startRun(workspace, { "title": `vite ${entry}`, "entry": entry, "runtime": "preview" }, bablr, span);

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

			stops.set(port, async function() {
				using stopping = parent.span("editor.workbench.dev-server.stop", { "port": port, "path": root });

				unfollow();
				unserve();
				server.stop();

				// (asked before its window closes, which ends its realms)
				const realms = (await askRealms({ "ask": "realms" })).map((answer) => answer.realm).filter((realm) => realm.startsWith(tag));
				const asked = realms.length > 0
					? await askRealms({ "ask": "ran", "realms": realms })
					: [];

				hub.publish("preview.close", { "port": port });
				unheard();

				// (each file's lines as its last version ran them: a page that went before a save ran the one before)
				const versions = versionsOf([
					...went,
					...asked
				]);
				const answers = [
					...went,
					...asked
				].map((answer) => ({
					...answer,
					"ran": Object.fromEntries(Object.entries(answer.ran ?? {}).filter(([file]) => answer.versions?.[file] === versions[file]))
				}));

				// (a dev server ends by being stopped, as it's meant to: that's a clean exit, not a run cut short)
				await run.keep({
					"exit": 0,
					"versions": versions,
					"reach": {
						"tests": [
							{
								"file": entry,
								"name": "run|" + entry,
								"ran": linesRan(answers)
							}
						],
						"replaced": (test) => test.name === "run|" + entry
					}
				});
				stopping.end({ "realms": realms.length + went.length });
			});

			const base = location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1);
			const url = new URL(virtualUrl(base, tab, port), location.href).href;

			hub.publish("preview.ready", { "port": port, "url": url });

			return url;
		},
		"stopDevServer": async function(port) {
			const stop = stops.get(port);

			stops.delete(port);
			await stop?.();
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
