import type { CpuProfile } from "@brianjenkins94/editor-api/cpuprofile";
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../../bablr";
import type { WorkspaceChange } from "../../shared/workspace-changes";
import type { Answered } from "./page-plugins";
import type { ProfiledTime, ServedModule } from "../profile-times";
import type { NodeRunner } from "../programs/node-runner";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { syncVersions } from "../../npm/versions";
import { linesRan, ownEditor, watchPages } from "../../shared/coverage";
import { parseVirtual, virtualUrl } from "../../shared/virtual-path";
import { WORKSPACE_CHANGED } from "../../shared/workspace-changes";
import { profileTimes, tookTimes } from "../profile-times";
import { inlineSourceMap, originalPosition } from "../profile-times/sourcemap";
import { startRun } from "../runs";
import { importsOf, packageAt, withProcess } from "./page-imports";
import { compiled, placed, plain } from "./page-module";
import { createPagePlugins } from "./page-plugins";
import { createPageResolver, jsxSourceOf } from "./page-resolve";
import { breakpointsOf } from "./page-stops";
import { watchPageValues } from "./page-values";

// (what changes under a served folder that its page doesn't load)
const UNWATCHED = /\/(?:\.git|node_modules|\.silo)(?:\/|$)/u;

// Where a file outside the served folder is, by its path, as Vite has it.
const OUTSIDE = "/@fs";

// What Vite's dev server gives a module as import.meta.env.
const ENV = `import.meta.env = ${JSON.stringify({
	"MODE": "development",
	"BASE_URL": "/",
	"DEV": true,
	"PROD": false,
	"SSR": false
})}; `;

interface Asked { "method"?: string; "url"?: string; "headers"?: Record<string, string>; "body"?: Uint8Array }

// A folder served on a port: almostnode's Vite dev server, reading the workspace from the disk as a program's packages
// do, and answering the tab's address for the port, which the service worker routes here. A change to a file under the
// folder goes to it from the workspace's store, which sees every worker's writes. (So it isn't started: starting it
// watches the disk, which sees only this thread's.) Its page is a run: what the page ran, in each realm it had, is kept
// as the server stops, with the time each of its functions took in each of the page's profiles (F-56) and what its calls
// outside did (`effects`, by the server's port: F-65).
export function createDevServers(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, effects: (port: number) => Effect[], parent: Logger): Pick<NodeRunner, "startDevServer" | "stopDevServer" | "onDevServerUpdate" | "onDevServerClosed" | "placeOf"> {
	const rpc = createRpcClient(hub);
	const stops = new Map<number, () => Promise<void>>();
	// (each port's workspace, and the module it served at each address)
	const serving = new Map<number, { "workspace": string; "served": Map<string, ServedModule> }>();

	return {
		"startDevServer": async function(port, root, { config, page = "" } = {}) {
			using span = parent.span("editor.workbench.dev-server.start", { "port": port, "path": root });
			const { ViteDevServer } = await import("almostnode/vite");

			// (as a run waits: a page imports from what the workspace has installed, and one missing leaves it blank)
			await syncVersions(vscode);

			const folder = root.replace(/\/+$/u, "");
			const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folder + "/index.html"))?.uri.path ?? folder;
			const entry = `${folder}/${page === ""
				? "index.html"
				: page}`.slice(workspace.length + 1);
			const tag = `${ownEditor()}:preview-${crypto.randomUUID().slice(0, 8)}-`;
			// (each module the page loaded, by its address under the folder: what its profiles' frames are found by)
			const served = new Map<string, ServedModule>();

			serving.set(port, { "workspace": workspace, "served": served });

			// (each profile's times, by file, and how long it sampled)
			const profiles: Promise<{ "ms": number; "times": Record<string, ProfiledTime[]> }>[] = [];
			// (each file's breakpoints, and the text of the version of it last served, by its path in the workspace: F-60)
			let breakpoints = breakpointsOf(vscode, folder);
			const sources = new Map<string, { "version": string; "source": string }>();
			// (the folders files are served from, each with its address: a package's as it's first asked for, the page's own, and
			// the rest of the workspace, which a page's relative imports may reach)
			const packages = new Map<string, string>();

			function addressOf(filePath: string): string | undefined {
				const [from, at] = [
					...packages,
					[folder, ""],
					[workspace, OUTSIDE + workspace]
				].find(([each]) => filePath.startsWith(each + "/")) ?? [];

				return from === undefined
					? undefined
					: at + filePath.slice(from.length);
			}

			const tab = await rpc.request("virtual.tab") as string;
			const base = location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1);
			const address = virtualUrl(base, tab, port);
			const jsx = await jsxSourceOf(workspace, folder);
			// (the import map the page was last given, made as it's served: what its modules' imports are looked up in)
			let imports: Record<string, string> | undefined;
			const plugins = createPagePlugins(vscode, folder, function(text) {
				span.info("vite.config", { "said": text });
			}, config);
			const resolver = createPageResolver(workspace, address, () => (imports ??= importsOf(workspace, folder, address)), plugins.ask, addressOf);
			const server = new ViteDevServer({
				"root": folder,
				"react": jsx === "react",
				"compile": async function(code, filePath) {
					const { "code": output, version } = await compiled(code, filePath.slice(workspace.length + 1), tag, breakpoints.get(filePath), { "jsx": jsx, "resolve": async (specifier) => resolver.resolve(specifier, filePath) });
					const map = inlineSourceMap(output);

					if (map !== undefined) {
						served.set(addressOf(filePath) ?? filePath, {
							"file": filePath.slice(workspace.length + 1),
							"source": code,
							"map": map
						});
					}

					sources.set(filePath.slice(workspace.length + 1), { "version": version, "source": code });

					// (on the module's first line, so its source map's lines hold)
					return code.includes("import.meta.env")
						? ENV + output
						: output;
				},
				"inline": async (code, filePath) => plain(code, filePath + ".ts", async (specifier) => resolver.resolve(specifier, filePath)),
				"imports": function() {
					resolver.forget();
					imports = importsOf(workspace, folder, address);

					return imports;
				},
				"locate": function(pathname) {
					if (pathname.startsWith(`${OUTSIDE}${workspace}/`)) {
						return pathname.slice(OUTSIDE.length);
					}

					const found = packageAt(workspace, pathname);

					if (found === undefined) {
						return undefined;
					}

					packages.set(found.folder, found.address);

					return found.folder + pathname.slice(found.address.length);
				}
			});
			const pages = watchPages(tag);
			const unprofiled = hub.subscribe("preview.profiled", function(data) {
				const { "port": at, profile } = data as { "port": number; "profile": CpuProfile };

				if (at !== port) {
					return;
				}

				profiles.push(profileTimes(profile, function(url) {
					const address = URL.canParse(url)
						? parseVirtual(new URL(url).pathname)
						: undefined;

					return address?.port === port
						? served.get(decodeURIComponent(address.rest))
						: undefined;
				}).then((times) => ({ "ms": (profile.endTime - profile.startTime) / 1000, "times": times }), () => ({ "ms": 0, "times": {} })));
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
				const made = await resolver.load(new URL(url, "http://localhost").pathname);

				if (made !== undefined) {
					return {
						"status": 200,
						"statusText": "OK",
						"headers": { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" },
						"body": new TextEncoder().encode(made.id === undefined
							? made.code
							: await plain(made.code, made.id, async (specifier) => resolver.resolve(specifier, made.id)))
					};
				}

				let response = await server.handleRequest(method, url, headers, body);

				// What nothing on the disk answers, a plugin may. (a browser asks for the icon by itself)
				if (response.statusCode === 404 && !url.startsWith("/favicon.ico")) {
					// (a config that can't run here leaves it what it was, not found)
					const { status, "headers": given, "body": said } = await plugins.ask({ "method": method, "url": url, "headers": headers }).catch(function(error: unknown): Answered {
						answering.warn("vite.config", { "error": String(error) });

						return {};
					});

					if (status !== undefined) {
						response = given["content-type"]?.startsWith("text/html") === true
							? await server.page(String(said), folder + new URL(url, "http://localhost").pathname)
							: { "statusCode": status, "statusMessage": "", "headers": given, "body": Buffer.from(said) };
					}
				}

				const { pathname } = new URL(url, "http://localhost");

				const own = response.statusCode === 200 && /\.m?js$/u.test(pathname)
					? packageAt(workspace, pathname)
					: undefined;

				if (own !== undefined) {
					const code = Buffer.from(response.body).toString("utf8");
					const body = Buffer.from(await placed(imports?.["node:process"] === undefined
						? code
						: withProcess(code), async (specifier) => resolver.resolve(specifier, own.folder + pathname.slice(own.address.length))));

					response = { ...response, "headers": { ...response.headers, "Content-Length": String(body.length) }, "body": body };
				}

				answering.end({ "status": response.statusCode });

				return {
					"status": response.statusCode,
					"statusText": response.statusMessage,
					"headers": response.headers,
					"body": new Uint8Array(response.body)
				};
			});
			// (a file whose breakpoints changed compiles again, and its page reloads)
			const unplaced = vscode.debug.onDidChangeBreakpoints(function() {
				const before = breakpoints;

				breakpoints = breakpointsOf(vscode, folder);

				for (const path of new Set([
					...before.keys(),
					...breakpoints.keys()
				])) {
					if (String(before.get(path)) !== String(breakpoints.get(path))) {
						server.recompile(path, path.slice(folder.length));
					}
				}
			});
			const unseen = watchPageValues(vscode, tag, workspace, (file) => sources.get(file), function(event) {
				hub.publish(`preview.values.${String(port)}`, event);
			});
			const unfollow = hub.subscribe(WORKSPACE_CHANGED, function(data) {
				for (const change of data as WorkspaceChange[]) {
					const changed = addressOf(change.path);

					if (changed !== undefined && !UNWATCHED.test(changed)) {
						server.notifyChange(changed, change.path);
					}
				}
			});

			stops.set(port, async function() {
				using stopping = parent.span("editor.workbench.dev-server.stop", { "port": port, "path": root });

				unfollow();
				unplaced.dispose();
				unseen();
				unprofiled();
				unserve();
				server.stop();
				plugins.stop();

				// (asked before its window closes, which ends its realms)
				const { answers, versions, took } = await pages.ran();

				// (and said before it closes, which forgets them)
				const reached = effects(port);

				hub.publish("preview.close", { "port": port });
				pages.stop();

				// (each function's time in all the page's profiles, as a share of all they sampled)
				const sampled = await Promise.all(profiles);
				const profiledMs = sampled.reduce((sum, each) => sum + each.ms, 0);
				const profiled: Record<string, ProfiledTime[]> = {};

				for (const { times } of sampled) {
					for (const [file, functions] of Object.entries(times)) {
						(profiled[file] ??= []).push(...functions.map((each) => ({ ...each, "profiledMs": profiledMs })));
					}
				}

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
						"replaces": {
							"names": ["run|" + entry]
						}
					},
					// (on the code, a profile someone took says more than its own sampler: its calls)
					"profiled": sampled.length > 0
						? profiled
						: await tookTimes(took, (file) => sources.get(file)?.source),
					"took": took,
					"effects": reached
				});
				stopping.end({ "realms": answers.length });
			});

			const url = new URL(address + page, location.href).href;

			hub.publish("preview.ready", { "port": port, "url": url });

			return url;
		},
		"stopDevServer": async function(port) {
			const stop = stops.get(port);

			stops.delete(port);
			await stop?.();
			serving.delete(port);
		},
		"placeOf": function(url, line, column) {
			const address = URL.canParse(url)
				? parseVirtual(new URL(url).pathname)
				: undefined;
			const { workspace, served } = serving.get(address?.port) ?? {};
			const module = served?.get(decodeURIComponent(address.rest));
			const original = module === undefined
				? undefined
				: originalPosition(module.map, line - 1, column - 1);

			return original === undefined
				? undefined
				: { "path": `${workspace}/${module.file}`, "line": original.line, "column": original.column };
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
