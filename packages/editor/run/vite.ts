// vite, as a vite.config.ts imports it in a run: what the editor's dev server takes from a config is its plugins' modules
// and their answers to requests (F-54). The server runs the config once it needs either, and asks on a channel until it stops.
import type { Answered, Asked } from "../workbench/dev-server/page-plugins";
// eslint-disable-next-line ts/no-restricted-imports -- a file a plugin names, as the program that runs the config reads it
import * as fs from "node:fs";

interface Hook { "handler": (...args: unknown[]) => unknown }

type Hooks = "resolveId" | "load" | "configResolved" | "configureServer" | "transformIndexHtml";

type Plugin = Partial<Record<Hooks, Hook["handler"] | Hook>>;

type One = Plugin | false | null | undefined | Nested[];

type Nested = One | Promise<One>;

interface Config { "plugins"?: Nested }

type Middleware = (request: unknown, response: unknown, next: (error?: unknown) => void) => unknown;

const channel = process.env["EDITOR_VITE"];

async function flat(nested: Nested): Promise<Plugin[]> {
	const each = await nested;

	if (Array.isArray(each)) {
		return (await Promise.all(each.map(flat))).flat();
	}

	return each === undefined || each === null || each === false
		? []
		: [each];
}

async function call(plugin: Plugin, name: Hooks, args: unknown[]): Promise<unknown> {
	const hook = plugin[name];

	return (typeof hook === "object"
		? hook.handler
		: hook)?.apply({}, args);
}

// What the first plugin that answers gives.
async function first(plugins: Plugin[], name: Hooks, args: unknown[]): Promise<unknown> {
	for (const plugin of plugins) {
		const given = await call(plugin, name, args);

		if (given !== undefined && given !== null && given !== false) {
			return given;
		}
	}

	return undefined;
}

async function moduleOf(plugins: Plugin[], specifier: string, importer: string | undefined): Promise<Answered> {
	const resolved = await first(plugins, "resolveId", [specifier, importer, {}]) as string | { "id": string } | undefined;

	if (resolved === undefined) {
		return {};
	}

	const id = typeof resolved === "string"
		? resolved
		: resolved.id;
	const loaded = await first(plugins, "load", [id]) as string | { "code": string } | undefined;

	// (one no plugin loads is a file)
	return {
		"id": id,
		"code": typeof loaded === "object"
			? loaded.code
			: loaded ?? fs.readFileSync(id, "utf8")
	};
}

// A request through what the plugins put in front of the server, or nothing where each of them passed it on.
async function responseOf(middlewares: Middleware[], { method, url, headers }: Extract<Asked, { "url": string }>): Promise<Answered> {
	const said = Promise.withResolvers<Answered>();
	const given: Record<string, string> = {};
	const response = {
		"statusCode": 200,
		"setHeader": function(name: string, value: unknown) {
			given[name.toLowerCase()] = String(value);
		},
		"end": function(body: string | Uint8Array = "") {
			said.resolve({ "status": response.statusCode, "headers": given, "body": body });
		}
	};

	(function pass(at: number): void {
		if (at === middlewares.length) {
			said.resolve({});

			return;
		}

		// (its own promise is the handler's: what it throws is an answer too)
		void (async () => middlewares[at]({ "method": method, "url": url, "headers": headers }, response, function(error) {
			if (error === undefined) {
				pass(at + 1);
			} else {
				said.reject(error as Error);
			}
		}))().catch(said.reject);
	}(0));

	return said.promise;
}

async function serve(name: string, config: Config): Promise<void> {
	const asks = new BroadcastChannel(name);
	const middlewares: Middleware[] = [];
	const resolved = { "root": process.cwd(), "base": "/", "command": "serve", "mode": "development" };

	const ready = (async function() {
		const plugins = await flat(config.plugins);

		for (const plugin of plugins) {
			await call(plugin, "configResolved", [{ ...resolved, "plugins": plugins }]);
		}

		for (const plugin of plugins) {
			await call(plugin, "configureServer", [
				{
					"config": resolved,
					"middlewares": {
						"use": function(...given: unknown[]) {
							if (given.length > 1) {
								throw new Error("Not yet implemented.");
							}

							middlewares.push(given[0] as Middleware);
						}
					},
					// (the workbench hears of each change in the workspace, with nothing to add)
					"watcher": { "add": function() { /* it's watched */ } },
					// (the dev server puts in what each of its pages has)
					"transformIndexHtml": async function(_url: string, html: string) {
						if (plugins.some((each) => each.transformIndexHtml !== undefined)) {
							throw new Error("Not yet implemented.");
						}

						return html;
					}
				}
			]);
		}

		return plugins;
	}());

	asks.addEventListener("message", function({ data }: MessageEvent<{ "id": number; "asked": Asked }>) {
		const { id, asked } = data;

		void ready.then(async (plugins) => ("url" in asked
			? responseOf(middlewares, asked)
			: moduleOf(plugins, asked.specifier, asked.importer))).catch((error: unknown) => ({ "error": String(error) })).then(function(answered) {
			asks.postMessage({ "id": id, "answered": answered });
		});
	});
	asks.postMessage({ "listening": true });

	// (a channel keeps no program going, and this one is there until its server stops)
	setInterval(() => { /* waiting to be asked */ }, 60_000);
}

export function defineConfig(config: Config | (() => unknown)): unknown {
	if (channel !== undefined) {
		if (typeof config === "function") {
			throw new Error("Not yet implemented.");
		}

		void serve(channel, config);
	}

	return config;
}
