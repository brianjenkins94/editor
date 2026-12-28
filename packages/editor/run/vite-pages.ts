import type { Plugin, ViteDevServer } from "vite";
import type { Breakpoints } from "./paused";
import { fs } from "@zenfs/core";

// A program's pages: the name their realms start with, the workspace their files are named in, and the breakpoints there, by
// file, which are told again on a channel of that name as they change.
export interface Pages { "tag": string; "root": string; "breakpoints": Breakpoints["files"] }

// (a module asked for as something else, its text or its address, isn't one the page runs)
const ASKED_AS = /^(?:[tv]=[^&]*&?)*$/u;

// What Vite is given in front of a program's own plugins: each of the workspace's modules counts what it runs and tells its
// values, as the editor's own dev server has it. What JSX compiles to stays Vite's to say.
function pagesPlugin({ tag, root, breakpoints }: Pages): Plugin {
	let counted = false;
	let files = breakpoints;

	// (a page's breakpoint keeps what was in scope there each time its line runs: F-60)
	const linesOf = (path: string, from = files): number[] => (from[path] ?? []).map(({ line }) => line + 1).toSorted((one, other) => one - other);

	// A file whose breakpoints changed compiles again, and its page starts over: a module run again in place would run beside
	// what it did before.
	function set(server: ViteDevServer, next: Breakpoints["files"]): void {
		const before = files;

		files = next;

		const { moduleGraph, hot } = server.environments.client;
		const changed = [...new Set([...Object.keys(before), ...Object.keys(next)])]
			.filter((path) => String(linesOf(path, before)) !== String(linesOf(path)))
			.flatMap((path) => [...moduleGraph.getModulesByFile(path) ?? []]);

		for (const module of changed) {
			moduleGraph.invalidateModule(module);
		}

		if (changed.length > 0) {
			hot.send({ "type": "full-reload" });
		}
	}

	return {
		"name": "editor-pages",
		"enforce": "pre",
		"apply": "serve",
		// (one that counts its own, as the editor's does, counted twice wouldn't load)
		"configResolved": function({ plugins }) {
			counted = plugins.some((plugin) => plugin.name === "coverage");
		},
		"configureServer": function(server) {
			const told = new BroadcastChannel(tag);

			told.addEventListener("message", function(event: MessageEvent<Breakpoints["files"]>) {
				set(server, event.data);
			});
			server.httpServer?.once("close", () => { told.close(); });
		},
		"transform": async function(code, id, options) {
			const [path, query = ""] = id.split("?");

			if (counted || options?.ssr === true || !path.startsWith(root + "/") || path.includes("/node_modules/") || !/\.[cm]?[jt]sx?$/u.test(path) || !ASKED_AS.test(query)) {
				return undefined;
			}

			// (one another plugin made or changed first has other lines than its file)
			if (!fs.existsSync(path) || fs.readFileSync(path, "utf8") !== code) {
				return undefined;
			}

			// (as a page first asks: what it takes loads after a run's worker is listening)
			const { compiled } = await import("../workbench/dev-server/page-module");
			const { "code": output } = await compiled(code, path.slice(root.length + 1), tag, linesOf(path), { "jsx": "preserve" });
			const [comment, map] = /\n\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/u.exec(output);

			return {
				"code": output.slice(0, -comment.length),
				"map": {
					...JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(map), (char) => char.charCodeAt(0)))) as { "mappings": string },
					"sources": [path]
				}
			};
		}
	};
}

// What a program, or a package it uses, imports, with Vite's own server given that plugin.
export function servingPages(pages: Pages): (id: string, loaded: unknown) => unknown {
	const made = new WeakMap<object, object>();

	return function(id, loaded) {
		if (id !== "vite") {
			return loaded;
		}

		const vite = loaded as typeof import("vite");

		if (!made.has(vite)) {
			made.set(vite, new Proxy(vite, {
				"get": function(target, key) {
					return key === "createServer"
						? async (config: import("vite").InlineConfig = {}) => target.createServer({
							...config,
							"plugins": [
								pagesPlugin(pages),
								...config.plugins ?? []
							]
						})
						: Reflect.get(target, key, target);
				}
			}));
		}

		return made.get(vite);
	};
}
