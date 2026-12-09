// (a run loads this file as a module of its own, with Node's built-ins and nothing else: not util's)
// eslint-disable-next-line ts/no-restricted-imports -- a run gives this file Node's fs, and no packages
import { readFileSync } from "node:fs";
import Module from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import { format } from "node:util";

// wrangler and cloudflare:workers as a run has them (D-25): createTestHarness runs the Worker wrangler.jsonc names in
// this realm, not workerd, and stands in for each binding it reaches.

interface Log { "timestamp": number; "level": string; "message": string }

interface Statement { "bind": (...values: unknown[]) => Statement; "first": (column?: string) => Promise<unknown>; "all": () => Promise<unknown>; "run": () => Promise<unknown> }

interface Database { "exec": (sql: string) => unknown; "prepare": (sql: string) => { "bind": (values: unknown[]) => void; "step": () => boolean; "getAsObject": () => Record<string, unknown>; "free": () => void }; "getRowsModified": () => number }

// What a run's host hands over (run/worker.ts): sql.js, ready to load its wasm in a browser, a Worker's main required
// into modules of its own, as workerd loads it, and each console call its packages make. Node's sql.js is imported, and
// its Worker shares the test's modules.
interface Host {
	// eslint-disable-next-line ts/naming-convention -- sql.js's
	"sqlite": () => Promise<{ "Database": new () => Database }>;
	"worker"?: (main: string) => unknown;
	"console": Set<(level: string, values: unknown[]) => void>;
}

// eslint-disable-next-line ts/naming-convention -- the host's, as the editor names what it hands a run
const host = (globalThis as { "__editorWrangler"?: Host }).__editorWrangler;

// What runs while the Worker's modules load sees Cloudflare's user agent, as workerd's does: util's logger writes its
// records to the console there, where workerd's logs are.
function asCloudflare<T>(load: () => T): T {
	Object.defineProperty(navigator, "userAgent", { "configurable": true, "value": "Cloudflare-Workers" });

	try {
		return load();
	} finally {
		Reflect.deleteProperty(navigator, "userAgent");
	}
}

async function sqlite(): Promise<new () => Database> {
	if (host !== undefined) {
		return (await host.sqlite()).Database;
	}

	const { "default": initSqlJs } = await import("sql.js");

	return (await initSqlJs()).Database as new () => Database;
}

// JSON with comments and trailing commas, as wrangler.jsonc is written.
function jsonc(text: string): unknown {
	const strings: string[] = [];
	const bare = text.replaceAll(/"(?:[^"\\]|\\.)*"/gu, function(string) {
		strings.push(string);

		return `"${strings.length - 1}"`;
	}).replaceAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, "").replaceAll(/,(\s*[}\]])/gu, "$1");

	return JSON.parse(bare.replaceAll(/"(\d+)"/gu, (_, index: string) => strings[Number(index)]));
}

// A Worker's .txt and .html are their text, as wrangler's default rules import them: required as such once a harness
// loads a Worker.
function textModules(): void {
	// eslint-disable-next-line ts/naming-convention -- Node's
	const loaders = (Module as unknown as { "_extensions": Record<string, (module: { "exports": unknown }, filename: string) => void> })._extensions;

	for (const extension of [".txt", ".html"]) {
		loaders[extension] = function(module, filename) {
			module.exports = readFileSync(filename, "utf8");
		};
	}
}

// What a binding the Worker reaches, before it's stood in for, does: say so where it's used.
function unbuilt(): object {
	return new Proxy({}, {
		"get": function() {
			throw new Error("Not yet implemented.");
		}
	});
}

// D1, as the Worker reaches it, over an in-memory SQLite.
function d1(database: Database) {
	function rows(sql: string, values: unknown[]): Record<string, unknown>[] {
		const statement = database.prepare(sql);
		const read: Record<string, unknown>[] = [];

		try {
			statement.bind(values.map((value) => (value === undefined
				? null
				: value)));

			while (statement.step()) {
				read.push(statement.getAsObject());
			}
		} finally {
			statement.free();
		}

		return read;
	}

	function prepared(sql: string, values: unknown[]): Statement {
		return {
			"bind": (...bound: unknown[]) => prepared(sql, bound),
			"first": function(column?: string) {
				const [row] = rows(sql, values);

				if (row === undefined) {
					return Promise.resolve(null);
				}

				return Promise.resolve(column === undefined
					? row
					: row[column]);
			},
			"all": function() {
				const results = rows(sql, values);

				return Promise.resolve({
					"results": results,
					"success": true,
					"meta": {
						"changes": database.getRowsModified()
					}
				});
			},
			"run": function() {
				rows(sql, values);

				return Promise.resolve({
					"results": [],
					"success": true,
					"meta": {
						"changes": database.getRowsModified()
					}
				});
			}
		};
	}

	return {
		"prepare": (sql: string) => prepared(sql, [])
	};
}

// Every console line, from the first harness listening on: workerd's logs are its Worker's console. A run's host tells
// each a package writes; in Node, the console is wrapped.
const listening = new Set<Log[]>();
let capturing = false;

function logged(level: string, values: unknown[]): void {
	for (const logs of listening) {
		logs.push({
			"timestamp": Date.now(),
			"level": level,
			"message": format(...values)
		});
	}
}

function capture(): void {
	if (capturing) {
		return;
	}

	capturing = true;

	if (host !== undefined) {
		host.console.add(logged);

		return;
	}

	const { "console": realm } = globalThis;

	for (const level of [
		"log",
		"info",
		"warn",
		"error",
		"debug"
	] as const) {
		const original = realm[level].bind(realm);

		realm[level] = function(...values: unknown[]) {
			logged(level, values);
			original(...values);
		};
	}
}

let ports = 8787;

export function createTestHarness({ root, workers }: { "root": string; "workers": { "configPath": string; "secrets"?: Record<string, string>; "vars"?: Record<string, string> }[] }) {
	const [{ configPath, secrets = {}, vars = {} }] = workers;
	// eslint-disable-next-line ts/naming-convention -- wrangler.jsonc's
	const config = jsonc(readFileSync(path.join(root, configPath), "utf8")) as { [binding: string]: unknown; "main": string; "vars"?: Record<string, unknown>; "d1_databases"?: { "binding": string }[] };
	const logs: Log[] = [];
	let base: URL | undefined;
	let handlers: { "fetch": (request: Request, env: object, context: object) => Promise<Response> } | undefined;
	let env: Record<string, unknown> | undefined;

	async function load() {
		textModules();

		const Database = await sqlite();
		const bindings: Record<string, unknown> = {};

		for (const { binding } of config.d1_databases ?? []) {
			bindings[binding] = d1(new Database());
		}

		for (const key of [
			"durable_objects",
			"r2_buckets",
			"ratelimits",
			"kv_namespaces",
			"send_email"
		]) {
			const listed = config[key] as { "bindings"?: { "name": string }[] } | { "name"?: string; "binding"?: string }[] | undefined;
			const named = Array.isArray(listed)
				? listed
				: listed?.bindings ?? [];

			for (const each of named) {
				bindings[(each as { "binding"?: string }).binding ?? (each as { "name": string }).name] = unbuilt();
			}
		}

		env = {
			...config.vars,
			...vars,
			...secrets,
			...bindings
		};

		const main = path.resolve(root, config.main);

		handlers = (host?.worker === undefined
			// (Node's import takes a file: URL for a drive's path)
			? await import(/^[A-Za-z]:/u.test(main)
				? url.pathToFileURL(main).href
				: main) as { "default": typeof handlers }
			: asCloudflare(() => host.worker(main) as { "default": typeof handlers })).default;
	}

	return {
		"listen": async function() {
			capture();
			listening.add(logs);
			await load();
			ports += 1;
			base = new URL(`http://127.0.0.1:${ports}/`);

			return { "url": base };
		},
		"close": function() {
			listening.delete(logs);

			return Promise.resolve();
		},
		// (a relative URL is the server's, as wrangler resolves it against listen's)
		"fetch": async function(input: string | URL | Request, init?: RequestInit): Promise<Response> {
			const request = input instanceof Request
				? input
				: new Request(new URL(input, base), init);

			return handlers.fetch(request, env, {
				"waitUntil": () => undefined,
				"passThroughOnException": () => undefined
			});
		},
		"getLogs": () => [...logs],
		"clearLogs": function() {
			logs.length = 0;
		},
		"getWorker": function() {
			throw new Error("Not yet implemented.");
		}
	};
}

export class DurableObject {
	public constructor() {
		throw new Error("Not yet implemented.");
	}
}

// Cloudflare's traces, which a run has none of: a span does nothing.
export const tracing = {
	"startSpan": () => ({
		"setAttributes": () => undefined,
		"recordException": () => undefined,
		"end": () => undefined
	}),
	"startActiveSpan": <T>(_name: string, run: (span: object) => T): T => run(tracing.startSpan())
};

// util's isEntry, which this file can't import; by that name, so a run that loads it drops the test below.
function isEntry(meta: ImportMeta): boolean {
	return meta.url === url.pathToFileURL(process.argv[1] ?? "").href;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const files = await import("@brianjenkins94/util/fs");
	const folder = await files.mkdtemp(path.join(files.tmpdir(), "wrangler-"));

	try {
		await files.writeFile(path.join(folder, "wrangler.jsonc"), [
			"{",
			"\t// the Worker, as wrangler.jsonc names it",
			"\t\"main\": \"src/index.ts\",",
			"\t\"vars\": { \"ENVIRONMENT\": \"local\", },",
			"\t\"d1_databases\": [{ \"binding\": \"DB\", \"database_name\": \"local\" }]",
			"}"
		].join("\n"));
		await files.mkdir(path.join(folder, "src"));
		await files.writeFile(path.join(folder, "src", "index.ts"), [
			"export default {",
			"\tasync fetch(request: Request, env: { \"ENVIRONMENT\": string; \"SECRET\": string; \"DB\": D1Database }) {",
			"\t\tawait env.DB.prepare(\"CREATE TABLE said (word TEXT)\").run();",
			"\t\tawait env.DB.prepare(\"INSERT INTO said (word) VALUES (?)\").bind(new URL(request.url).pathname).run();",
			"\t\tconsole.log({ \"path\": new URL(request.url).pathname });",
			"\t\treturn Response.json({ \"environment\": env.ENVIRONMENT, \"secret\": env.SECRET, \"said\": await env.DB.prepare(\"SELECT word FROM said\").first(\"word\") });",
			"\t}",
			"};"
		].join("\n"));

		// The Worker wrangler.jsonc names answers a request, with its vars, the test's secrets and its D1, and what it
		// logs is the harness's logs.
		const server = createTestHarness({
			"root": folder,
			"workers": [
				{
					"configPath": "wrangler.jsonc",
					"secrets": { "SECRET": "kept" }
				}
			]
		});

		await server.listen();

		const response = await server.fetch("/health");

		assert.deepEqual(await response.json(), { "environment": "local", "secret": "kept", "said": "/health" });
		assert.match(JSON.stringify(server.getLogs()), /path: '\/health'/u);
		server.clearLogs();
		assert.deepEqual(server.getLogs(), []);
		await server.close();
	} finally {
		await files.rm(folder, { "force": true, "recursive": true });
	}
}
