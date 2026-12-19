// (a run loads this file as a module of its own, with Node's built-ins and nothing else: not util's)
import { createHash, randomBytes } from "node:crypto";
// eslint-disable-next-line ts/no-restricted-imports -- a run gives this file Node's fs, and no packages
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import Module from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import { format } from "node:util";

// wrangler and cloudflare:workers as a run has them (D-25): createTestHarness runs the Worker wrangler.jsonc names in
// this realm, not workerd, and stands in for each binding it reaches.

interface Log { "timestamp": number; "level": string; "message": string }

interface Statement { "bind": (...values: unknown[]) => Statement; "first": (column?: string) => Promise<unknown>; "all": () => Promise<Result>; "run": () => Promise<Result> }

// eslint-disable-next-line ts/naming-convention -- D1's
interface Result { "results": Record<string, unknown>[]; "success": true; "meta": { "changes": number; "last_row_id": number; "rows_read": number; "rows_written": number; "duration": number } }

interface Prepared { "bind": (values: unknown[]) => void; "step": () => boolean; "getAsObject": () => Record<string, unknown>; "free": () => void }

interface Database { "exec": (sql: string) => { "values": unknown[][] }[]; "iterateStatements": (sql: string) => Iterable<Prepared> }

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

// What workerd adds to crypto.subtle: timingSafeEqual, which compares two buffers of one length in time that doesn't
// depend on where they differ, and throws for two lengths. Added once a harness loads a Worker.
function timingSafeEqual(): void {
	const subtle = Object.getPrototypeOf(crypto.subtle) as Record<string, unknown>;

	if (subtle["timingSafeEqual"] !== undefined) {
		return;
	}

	const bytes = (buffer: ArrayBuffer | ArrayBufferView) => (ArrayBuffer.isView(buffer)
		? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
		: new Uint8Array(buffer));

	Object.defineProperty(subtle, "timingSafeEqual", {
		"configurable": true,
		"writable": true,
		"value": function(given: ArrayBuffer | ArrayBufferView, expected: ArrayBuffer | ArrayBufferView) {
			const left = bytes(given);
			const right = bytes(expected);

			if (left.byteLength !== right.byteLength) {
				throw new TypeError("Input buffers must have the same byte length.");
			}

			let difference = 0;

			for (let index = 0; index < left.byteLength; index += 1) {
				difference |= left[index] ^ right[index];
			}

			return difference === 0;
		}
	});
}

// A Worker's .txt and .html are their text, as wrangler's default rules import them: each resolves to a module whose
// default export is its text, once a harness loads a Worker.
let texts: { "deregister": () => void } | undefined;

function textModules(): void {
	texts ??= Module.registerHooks({
		"resolve": function(specifier, context, next) {
			const resolved = next(specifier, context);

			if (!/\.(?:txt|html)$/u.test(resolved.url)) {
				return resolved;
			}

			const file = resolved.url.startsWith("file:") ? url.fileURLToPath(resolved.url) : resolved.url;

			return { "url": `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(readFileSync(file, "utf8"))};`)}`, "shortCircuit": true };
		}
	});
}

// What a binding the Worker reaches, before it's stood in for, does: say so where it's used.
function unbuilt(): object {
	return new Proxy({}, {
		"get": function() {
			throw new Error("Not yet implemented.");
		}
	});
}

// What SQLite says of one query, each of its statements in turn, as D1 and a Durable Object's storage run it: the rows
// of the last, and what all of them changed.
function executed(database: Database, sql: string, values: unknown[]) {
	const [[[before]]] = database.exec("SELECT total_changes()").map((each) => each.values);
	let rows: Record<string, unknown>[] = [];

	for (const statement of database.iterateStatements(sql)) {
		rows = [];

		if (values.length > 0) {
			statement.bind(values.map(function(value) {
				if (value === undefined) {
					return null;
				}

				if (typeof value === "boolean") {
					return Number(value);
				}

				return value;
			}));
		}

		while (statement.step()) {
			rows.push(statement.getAsObject());
		}
	}

	const [[[after, last]]] = database.exec("SELECT total_changes(), last_insert_rowid()").map((each) => each.values);

	return {
		"rows": rows,
		"changes": Number(after) - Number(before),
		"last": Number(last)
	};
}

// What a call returns, as a promise that rejects with what it throws, as D1's do.
function settled<T>(call: () => T): Promise<T> {
	return new Promise(function(resolve) {
		resolve(call());
	});
}

// D1, as the Worker reaches it, over an in-memory SQLite.
function d1(database: Database) {
	function result(sql: string, values: unknown[]): Result {
		const { rows, changes, last } = executed(database, sql, values);

		return {
			"results": rows,
			"success": true,
			"meta": {
				"changes": changes,
				"last_row_id": last,
				"rows_read": rows.length,
				"rows_written": changes,
				"duration": 0
			}
		};
	}

	function prepared(sql: string, values: unknown[]): Statement {
		return {
			"bind": (...bound: unknown[]) => prepared(sql, bound),
			"first": (column?: string) => settled(function() {
				const [row] = result(sql, values).results;

				if (row === undefined) {
					return null;
				}

				return column === undefined
					? row
					: row[column];
			}),
			"all": () => settled(() => result(sql, values)),
			"run": () => settled(() => result(sql, values))
		};
	}

	return {
		"prepare": (sql: string) => prepared(sql, []),
		// (in order, all or none, as D1 runs a batch)
		"batch": async function(statements: Statement[]) {
			executed(database, "SAVEPOINT batch", []);

			try {
				const results: Result[] = [];

				for (const statement of statements) {
					results.push(await statement.all());
				}

				executed(database, "RELEASE batch", []);

				return results;
			} catch (error) {
				executed(database, "ROLLBACK TO batch", []);
				executed(database, "RELEASE batch", []);

				throw error;
			}
		}
	};
}

const SECRET = randomBytes(32).toString("hex");

// A Durable Object's id: 64 hex digits, as workerd's are.
class DurableObjectId {
	public readonly name: string | undefined;

	private readonly id: string;

	public constructor(id: string, name?: string) {
		this.id = id;
		this.name = name;
	}

	public toString(): string {
		return this.id;
	}

	public equals(other: DurableObjectId): boolean {
		return other.toString() === this.id;
	}
}

// One Durable Object: its SQLite storage, its alarm, which a run keeps but never fires (a test calls what it would), and
// the instance the Worker's class makes, made when it's first called.
interface Instance { "database": Database; "alarm": number | null; "gate": Promise<unknown>; "object"?: object }

// A namespace of Durable Objects, as the Worker reaches one: each id's object, called over RPC as a stub, which a method
// is called on as a promise.
function durableObjects(Database: new () => Database, made: Map<string, Instance>, named: string, construct: (named: string) => { "class": new (state: object, env: object) => object; "env": object }) {
	// An id is its namespace's: 32 hex digits of its own, then a MAC of them keyed by the namespace, as workerd's are, so
	// one made up, or another namespace's, isn't taken.
	function minted(own: string): string {
		return own + createHash("sha256").update(SECRET + named + own).digest("hex").slice(0, 32);
	}

	function instance(id: DurableObjectId): Instance {
		if (!made.has(id.toString())) {
			made.set(id.toString(), {
				"database": new Database(),
				"alarm": null,
				"gate": Promise.resolve()
			});
		}

		return made.get(id.toString());
	}

	function object(id: DurableObjectId): object {
		const each = instance(id);

		if (each.object === undefined) {
			const storage = {
				"sql": {
					"exec": function(sql: string, ...values: unknown[]) {
						const { rows, changes } = executed(each.database, sql, values);

						return {
							"toArray": () => rows,
							"one": function() {
								if (rows.length !== 1) {
									throw new Error("Expected exactly one result from SQL query, but got " + rows.length + ".");
								}

								return rows[0];
							},
							"rowsRead": rows.length,
							"rowsWritten": changes,
							[Symbol.iterator]: () => rows[Symbol.iterator]()
						};
					}
				},
				"getAlarm": () => Promise.resolve(each.alarm),
				"setAlarm": function(time: number | Date) {
					each.alarm = Number(time);

					return Promise.resolve();
				},
				"deleteAlarm": function() {
					each.alarm = null;

					return Promise.resolve();
				},
				"deleteAll": function() {
					each.database = new Database();

					return Promise.resolve();
				}
			};
			const { "class": Class, env } = construct(named);

			each.object = new Class({
				"id": id,
				"storage": storage,
				// (a call that comes in meanwhile waits for it, and so does another that blocks, as workerd's input gate holds them)
				"blockConcurrencyWhile": function(callback: () => Promise<unknown>) {
					const blocking = each.gate.then(callback);

					each.gate = blocking.catch(() => undefined);

					return blocking;
				},
				"waitUntil": () => undefined
			}, env);
		}

		return each.object;
	}

	return {
		"idFromName": (name: string) => new DurableObjectId(minted(createHash("sha256").update(name).digest("hex").slice(0, 32)), name),
		"idFromString": function(id: string) {
			if (!/^[\da-f]{64}$/u.test(id) || minted(id.slice(0, 32)) !== id) {
				throw new TypeError("Invalid Durable Object ID: not one of this namespace's.");
			}

			return new DurableObjectId(id);
		},
		"newUniqueId": () => new DurableObjectId(minted(randomBytes(16).toString("hex"))),
		"get": function(id: DurableObjectId) {
			return new Proxy({}, {
				"get": function(_, method) {
					if (method === "then") {
						return undefined;
					}

					if (method === "id") {
						return id;
					}

					return async function(...values: unknown[]) {
						const called = object(id);

						await instance(id).gate;

						return Reflect.apply(called[method] as (...values: unknown[]) => unknown, called, values);
					};
				}
			});
		}
	};
}

// An R2 bucket, in memory: each key's bytes and metadata. A put made only if none is there yet (If-None-Match: *)
// leaves one that is, as R2's does.
function bucket() {
	const stored = new Map<string, { "bytes": Uint8Array<ArrayBuffer>; "uploaded": Date; "httpMetadata": object; "customMetadata": Record<string, string> }>();

	function described(key: string) {
		const { bytes, uploaded, httpMetadata, customMetadata } = stored.get(key);

		return {
			"key": key,
			"size": bytes.byteLength,
			"etag": createHash("md5").update(bytes).digest("hex"),
			"uploaded": uploaded,
			"httpMetadata": httpMetadata,
			"customMetadata": customMetadata
		};
	}

	return {
		"put": async function(key: string, value: BodyInit | null, options: { "onlyIf"?: Headers | Record<string, string>; "httpMetadata"?: object; "customMetadata"?: Record<string, string> } = {}) {
			if (new Headers(options.onlyIf).get("if-none-match") === "*" && stored.has(key)) {
				return null;
			}

			stored.set(key, {
				"bytes": new Uint8Array(await new Response(value).arrayBuffer()),
				"uploaded": new Date(),
				"httpMetadata": options.httpMetadata ?? {},
				"customMetadata": options.customMetadata ?? {}
			});

			return described(key);
		},
		"get": function(key: string) {
			if (!stored.has(key)) {
				return Promise.resolve(null);
			}

			const body = new Response(stored.get(key).bytes);

			return Promise.resolve({
				...described(key),
				"body": body.body,
				"text": async () => body.text(),
				"json": async () => body.json() as Promise<unknown>,
				"arrayBuffer": async () => body.arrayBuffer()
			});
		},
		"head": (key: string) => Promise.resolve(stored.has(key)
			? described(key)
			: null),
		"delete": function(keys: string | string[]) {
			for (const key of [keys].flat()) {
				stored.delete(key);
			}

			return Promise.resolve();
		},
		"list": function({ prefix = "", limit = 1000 }: { "prefix"?: string; "limit"?: number } = {}) {
			const keys = Array.from(stored.keys()).filter((key) => key.startsWith(prefix)).sort();

			return Promise.resolve({
				"objects": keys.slice(0, limit).map(described),
				"truncated": keys.length > limit,
				"delimitedPrefixes": []
			});
		}
	};
}

// Workers Assets, served ahead of the Worker as wrangler serves them: a file under the assets directory by its path, or
// with .html or /index.html after it, typed by its extension, with the headers its _headers rules give that path.
const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".txt": "text/plain; charset=utf-8"
};

function assets(directory: string) {
	const rules: { "pattern": RegExp; "headers": [string, string][] }[] = [];
	const rulesFile = path.join(directory, "_headers");
	const lines = existsSync(rulesFile)
		? readFileSync(rulesFile, "utf8").split(/\r?\n/u)
		: [];

	// (a path's line, unindented, then its headers, indented; # for a comment)
	for (const line of lines.filter((each) => each.trim() !== "" && !each.trim().startsWith("#"))) {
		if (/^\s/u.test(line)) {
			const colon = line.indexOf(":");

			rules.at(-1)?.headers.push([
				line.slice(0, colon).trim(),
				line.slice(colon + 1).trim()
			]);
		} else {
			const pattern = line.trim().replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*").replaceAll(/:\w+/gu, "[^/]+");

			rules.push({
				"pattern": new RegExp(`^${pattern}$`, "u"),
				"headers": []
			});
		}
	}

	return function(url: URL): Response | undefined {
		const pathname = decodeURIComponent(url.pathname);
		const found = [
			pathname,
			pathname + ".html",
			path.posix.join(pathname, "index.html")
		].filter((candidate) => !path.posix.basename(candidate).startsWith("_")).map((candidate) => path.join(directory, candidate)).find((candidate) => existsSync(candidate) && statSync(candidate).isFile());

		if (found === undefined) {
			return undefined;
		}

		const headers = new Headers({ "content-type": TYPES[path.extname(found)] ?? "application/octet-stream" });

		for (const rule of rules.filter(({ pattern }) => pattern.test(pathname))) {
			for (const [name, value] of rule.headers) {
				headers.set(name, value);
			}
		}

		return new Response(readFileSync(found), { "headers": headers });
	};
}

// An email as the Worker's email handler gets it, from wrangler's /cdn-cgi/handler/email: the sender and recipient it
// was posted with, the raw message's headers, and what the Worker rejects it with.
function emailMessage(from: string, to: string, raw: string) {
	const [head] = raw.split(/\r?\n\r?\n/u);
	const headers = new Headers();

	for (const line of head.replaceAll(/\r?\n[\t ]+/gu, " ").split(/\r?\n/u)) {
		const colon = line.indexOf(":");

		if (colon > 0) {
			headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
		}
	}

	const message = {
		"from": from,
		"to": to,
		"headers": headers,
		"raw": new Response(raw).body,
		"rawSize": new TextEncoder().encode(raw).byteLength,
		"rejected": undefined as string | undefined,
		"setReject": function(reason: string) {
			message.rejected = reason;
		},
		"forward": function() {
			throw new Error("Not yet implemented.");
		},
		"reply": function() {
			throw new Error("Not yet implemented.");
		}
	};

	return message;
}

// The headers Node's fetch adds to a request that doesn't set them.
const NODE_FETCH = {
	"accept": "*/*",
	"accept-language": "*",
	"accept-encoding": "gzip, deflate",
	"sec-fetch-mode": "cors",
	"user-agent": "node"
};

// A Worker's response once workerd has sent it whole: its body read to the end whether or not the test reads it, so what
// the Worker does as the body ends (a TransformStream's flush) has run, as it has by the time Node's fetch sends the next
// request on that connection.
async function sent(response: Response): Promise<Response> {
	if (response.body === null) {
		return response;
	}

	return new Response(await response.arrayBuffer(), {
		"status": response.status,
		"statusText": response.statusText,
		"headers": response.headers
	});
}

// A rate limit, as wrangler's simple one counts: so many calls a key in each period.
function rateLimit({ limit, period }: { "limit": number; "period": number }) {
	const counted = new Map<string, { "since": number; "count": number }>();

	return {
		"limit": function({ key }: { "key": string }) {
			const now = Date.now();
			const window = counted.get(key);

			if (window === undefined || now - window.since >= period * 1000) {
				counted.set(key, { "since": now, "count": 1 });

				return Promise.resolve({ "success": true });
			}

			window.count += 1;

			return Promise.resolve({ "success": window.count <= limit });
		}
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
	const config = jsonc(readFileSync(path.join(root, configPath), "utf8")) as { [binding: string]: unknown; "main": string; "vars"?: Record<string, unknown>; "d1_databases"?: { "binding": string; "migrations_dir"?: string }[]; "durable_objects"?: { "bindings": { "name": string; "class_name": string }[] }; "ratelimits"?: { "name": string; "simple": { "limit": number; "period": number } }[]; "r2_buckets"?: { "binding": string }[]; "assets"?: { "directory": string } };
	const logs: Log[] = [];
	const databases = new Map<string, Database>();
	const objects = new Map<string, Map<string, Instance>>();
	let base: URL | undefined;
	let worker: Record<string, unknown> & { "default": { "fetch": (request: Request, env: object, context: object) => Promise<Response>; "scheduled": (controller: object, env: object, context: object) => Promise<void>; "email": (message: object, env: object, context: object) => Promise<void> } } | undefined;
	let env: Record<string, unknown> | undefined;

	let asset: ReturnType<typeof assets> | undefined;

	// A handler's run, done once what it waits on is.
	async function invoked(handler: (context: object) => Promise<unknown>): Promise<void> {
		const waits: Promise<unknown>[] = [];

		await handler({
			"waitUntil": (promise: Promise<unknown>) => waits.push(promise),
			"passThroughOnException": () => undefined
		});
		await Promise.all(waits);
	}

	async function scheduled(cron: string): Promise<void> {
		await invoked((context) => worker.default.scheduled({
			"cron": cron,
			"scheduledTime": Date.now(),
			"noRetry": () => undefined
		}, env, context));
	}

	async function load() {
		if (config.assets !== undefined) {
			asset = assets(path.join(root, config.assets.directory));
		}

		textModules();
		timingSafeEqual();

		const Database = await sqlite();
		const bindings: Record<string, unknown> = {};

		for (const { binding } of config.d1_databases ?? []) {
			databases.set(binding, new Database());
			bindings[binding] = d1(databases.get(binding));
		}

		// (each object is made once the Worker's loaded, from its class and env)
		const loaded = (named: string) => ({
			"class": worker[named] as new (state: object, env: object) => object,
			"env": env
		});

		for (const { name, "class_name": named } of config.durable_objects?.bindings ?? []) {
			objects.set(name, new Map());
			bindings[name] = durableObjects(Database, objects.get(name), named, loaded);
		}

		for (const { name, simple } of config.ratelimits ?? []) {
			bindings[name] = rateLimit(simple);
		}

		for (const { binding } of config.r2_buckets ?? []) {
			bindings[binding] = bucket();
		}

		for (const key of [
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

		worker = host?.worker === undefined
			// (Node's import takes a file: URL for a drive's path)
			? await import(/^[A-Za-z]:/u.test(main)
				? url.pathToFileURL(main).href
				: main) as typeof worker
			: asCloudflare(() => host.worker(main) as typeof worker);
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
		// (wrangler's own routes first: a cron run, an email delivered; then an asset; then the Worker)
		"fetch": async function(input: string | URL | Request, init?: RequestInit): Promise<Response> {
			const request = input instanceof Request
				? input
				: new Request(new URL(input, base), init);
			const url = new URL(request.url);

			// (what Node's fetch sends of its own, as the request reaches workerd through it)
			for (const [name, value] of Object.entries(NODE_FETCH)) {
				if (!request.headers.has(name)) {
					request.headers.set(name, value);
				}
			}

			request.headers.set("host", url.host);

			if (url.pathname === "/cdn-cgi/handler/scheduled") {
				await scheduled(url.searchParams.get("cron") ?? "");

				return new Response("Ran scheduled event");
			}

			if (url.pathname === "/cdn-cgi/handler/email") {
				const message = emailMessage(url.searchParams.get("from") ?? "", url.searchParams.get("to") ?? "", await request.text());

				await invoked((context) => worker.default.email(message, env, context));

				return message.rejected === undefined
					? new Response("Worker successfully processed email")
					: new Response(message.rejected, { "status": 400 });
			}

			const served = request.method === "GET" || request.method === "HEAD"
				? asset?.(url)
				: undefined;

			return served ?? sent(await worker.default.fetch(request, env, {
				"waitUntil": () => undefined,
				"passThroughOnException": () => undefined
			}));
		},
		"getLogs": () => [...logs],
		"clearLogs": function() {
			logs.length = 0;
		},
		"getWorker": () => ({
			// (each of the database's migrations, in order, as wrangler applies them)
			"applyD1Migrations": function(binding: string) {
				const { "migrations_dir": migrations = "migrations" } = config.d1_databases.find((each) => each.binding === binding);
				const folder = path.join(root, migrations);

				for (const name of readdirSync(folder).filter((each) => each.endsWith(".sql")).sort()) {
					databases.get(binding).exec(readFileSync(path.join(folder, name), "utf8"));
				}

				return Promise.resolve();
			},
			"getEnv": () => Promise.resolve(env),
			// (the cron's run, done once what it waits on is)
			"scheduled": async ({ cron }: { "cron": string }) => scheduled(cron),
			"getDurableObjectStorage": function(binding: string, { id }: { "id": string }) {
				const namespace = env[binding] as ReturnType<typeof durableObjects>;
				const made = objects.get(binding);

				namespace.idFromString(id);

				if (!made.has(id)) {
					throw new Error("Unable to find the Durable Object " + id + ".");
				}

				return Promise.resolve({
					"exec": (sql: string, ...values: unknown[]) => Promise.resolve(executed(made.get(id).database, sql, values).rows)
				});
			},
			"listDurableObjectIds": (binding: string) => Promise.resolve(Array.from(objects.get(binding).keys()))
		})
	};
}

export class DurableObject {
	protected readonly ctx: object;

	protected readonly env: object;

	public constructor(ctx: object, env: object) {
		this.ctx = ctx;
		this.env = env;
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
			"\t\"d1_databases\": [{ \"binding\": \"DB\", \"database_name\": \"local\", \"migrations_dir\": \"migrations\" }],",
			"\t\"durable_objects\": { \"bindings\": [{ \"name\": \"COUNTER\", \"class_name\": \"Counter\" }] },",
			"\t\"r2_buckets\": [{ \"binding\": \"COPIES\", \"bucket_name\": \"local\" }],",
			"\t\"assets\": { \"directory\": \"public\" }",
			"}"
		].join("\n"));
		// (an ES module, as every package here is)
		await files.writeFile(path.join(folder, "package.json"), "{ \"type\": \"module\" }\n");
		await files.mkdir(path.join(folder, "src"));
		await files.mkdir(path.join(folder, "migrations"));
		await files.mkdir(path.join(folder, "public"));
		await files.writeFile(path.join(folder, "public", "sign-in.html"), "Your code is ABCD-2345.");
		await files.writeFile(path.join(folder, "public", "_headers"), "# the sign-in page\n/sign-in*\n  X-Frame-Options: DENY\n");
		await files.writeFile(path.join(folder, "migrations", "0002_seen.sql"), "INSERT INTO seen (word) VALUES ('second');");
		await files.writeFile(path.join(folder, "migrations", "0001_seen.sql"), "CREATE TABLE seen (word TEXT);\nINSERT INTO seen (word) VALUES ('first');");
		await files.writeFile(path.join(folder, "src", "greeting.txt"), "Your code is {code}.");
		await files.writeFile(path.join(folder, "src", "index.ts"), [
			"import GREETING from \"./greeting.txt\";",
			"export class Counter {",
			"\tconstructor(ctx, env) { this.ctx = ctx; this.sql = ctx.storage.sql; this.sql.exec(\"CREATE TABLE IF NOT EXISTS hits (at INTEGER)\"); }",
			"\tasync counted() { let seen; await this.ctx.blockConcurrencyWhile(async () => { seen = this.sql.exec(\"SELECT count(*) AS hits FROM hits\").one().hits; await new Promise((resolve) => setTimeout(resolve, 5)); this.sql.exec(\"INSERT INTO hits (at) VALUES (0)\"); }); return seen; }",
			"\thit() { this.sql.exec(\"INSERT INTO hits (at) VALUES (?)\", Date.now()); return this.sql.exec(\"SELECT count(*) AS hits FROM hits\").one().hits; }",
			"}",
			"export default {",
			"\tasync scheduled(controller, env) { await env.DB.prepare(\"CREATE TABLE IF NOT EXISTS crons (cron TEXT)\").run(); await env.DB.prepare(\"INSERT INTO crons (cron) VALUES (?)\").bind(controller.cron).run(); },",
			"\tasync email(message) { if (message.to !== \"inbox@example.com\" || message.headers.get(\"subject\") !== \"hello\") message.setReject(\"no such address\"); },",
			"\tasync fetch(request: Request, env: { \"ENVIRONMENT\": string; \"SECRET\": string; \"DB\": D1Database; \"COUNTER\": DurableObjectNamespace }) {",
			"\t\tif (new URL(request.url).pathname === \"/greeting\") return new Response(GREETING);",
			"\t\tif (new URL(request.url).pathname === \"/hit\") return Response.json(await env.COUNTER.get(env.COUNTER.idFromName(\"one\")).hit());",
			"\t\tif (new URL(request.url).pathname === \"/headers\") return Response.json(Object.fromEntries(request.headers));",
			"\t\tif (new URL(request.url).pathname === \"/streamed\") return new Response(new Response(\"streamed\").body.pipeThrough(new TransformStream({ async flush() { await env.DB.prepare(\"CREATE TABLE IF NOT EXISTS flushed (at INTEGER)\").run(); await env.DB.prepare(\"INSERT INTO flushed (at) VALUES (1)\").run(); } })));",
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

		// The Worker's crypto.subtle has workerd's timingSafeEqual.
		const subtle = crypto.subtle as SubtleCrypto & { "timingSafeEqual": (a: ArrayBufferView, b: ArrayBufferView) => boolean };

		assert.equal(subtle.timingSafeEqual(new TextEncoder().encode("ABCD-2345"), new TextEncoder().encode("ABCD-2345")), true);
		assert.equal(subtle.timingSafeEqual(new TextEncoder().encode("ABCD-2345"), new TextEncoder().encode("ABCD-2346")), false);
		assert.throws(() => subtle.timingSafeEqual(new Uint8Array(2), new Uint8Array(3)), TypeError);

		const response = await server.fetch("/health");

		assert.deepEqual(await response.json(), { "environment": "local", "secret": "kept", "said": "/health" });
		assert.match(JSON.stringify(server.getLogs()), /path: '\/health'/u);
		server.clearLogs();
		assert.deepEqual(server.getLogs(), []);

		// Its migrations apply in order, and the env it's given is the one getEnv gives.
		const worker = server.getWorker();

		await worker.applyD1Migrations("DB");

		const env = await worker.getEnv() as Record<string, ReturnType<typeof d1>>;

		await assert.rejects(env["DB"].prepare("SELECT word FROM unseen").first(), /no such table/u);
		assert.deepEqual((await env["DB"].prepare("SELECT word FROM seen").all()).results, [
			{ "word": "first" },
			{ "word": "second" }
		]);

		// A Durable Object is called over RPC, the same one for the same name, and its storage is read as the test's.
		// A Worker's .txt is its text, as wrangler's default rules import it.
		assert.equal(await (await server.fetch("/greeting")).text(), "Your code is {code}.");
		assert.equal(await (await server.fetch("/hit")).json(), 1);
		assert.equal(await (await server.fetch("/hit")).json(), 2);

		const [id] = await worker.listDurableObjectIds("COUNTER");
		const storage = await worker.getDurableObjectStorage("COUNTER", { "id": id });

		// An R2 bucket keeps what's put, and a put only if there's none yet leaves the first.
		const { "COPIES": copies } = await worker.getEnv() as Record<string, ReturnType<typeof bucket>>;
		const once = {
			"onlyIf": { "if-none-match": "*" }
		};

		assert.equal((await copies.put("routine/000000000001.json", "{\"event\":\"sign_in\"}", once)).size, 19);
		assert.equal(await copies.put("routine/000000000001.json", "{}", once), null);
		assert.deepEqual(await (await copies.get("routine/000000000001.json")).json(), { "event": "sign_in" });
		assert.deepEqual((await copies.list({ "prefix": "routine/" })).objects.map(({ key }) => key), ["routine/000000000001.json"]);

		// An asset is served ahead of the Worker, by its path without .html, with its _headers.
		const page = await server.fetch("/sign-in");

		assert.equal(await page.text(), "Your code is ABCD-2345.");
		assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
		assert.equal(page.headers.get("x-frame-options"), "DENY");

		// wrangler's routes run a cron, and deliver an email the Worker takes or rejects.
		assert.equal((await server.fetch("/cdn-cgi/handler/scheduled?cron=17+3+*+*+*")).status, 200);
		assert.deepEqual((await env["DB"].prepare("SELECT cron FROM crons").all()).results, [
			{ "cron": "17 3 * * *" }
		]);

		const deliver = async (to: string) => server.fetch(`/cdn-cgi/handler/email?${new URLSearchParams({ "from": "someone@example.com", "to": to })}`, {
			"method": "POST",
			"body": "From: someone@example.com\r\nSubject: hello\r\n\r\nthe body\r\n"
		});

		assert.equal((await deliver("inbox@example.com")).status, 200);
		assert.equal((await deliver("anyone@example.com")).status, 400);

		assert.deepEqual(await storage.exec("SELECT count(*) AS hits FROM hits"), [
			{ "hits": 2 }
		]);

		// Calls that block it together run one at a time, each seeing what the last left.
		const namespace = env["COUNTER"] as unknown as ReturnType<typeof durableObjects>;

		// An id is taken only from its namespace.
		assert.equal(namespace.idFromString(id).toString(), id);
		assert.throws(() => namespace.idFromString("3f2a".repeat(16)), TypeError);

		const counter = namespace.get(namespace.idFromString(id)) as { "counted": () => Promise<number> };
		const counted = await Promise.all([
			counter.counted(),
			counter.counted(),
			counter.counted()
		]);

		assert.deepEqual(counted, [2, 3, 4]);

		// A request reaches the Worker with what Node's fetch adds, as wrangler's harness sends it through Node's.
		const seen = await (await server.fetch("/headers", {
			"headers": { "user-agent": "my-mcp-server/1.0" }
		})).json() as Record<string, string>;

		assert.equal(seen["sec-fetch-mode"], "cors");
		assert.equal(seen["user-agent"], "my-mcp-server/1.0");
		assert.match(seen["host"], /^127\.0\.0\.1:\d+$/u);

		// A response's body is sent to its end, though the test never reads it.
		await server.fetch("/streamed");
		assert.deepEqual((await env["DB"].prepare("SELECT at FROM flushed").all()).results, [
			{ "at": 1 }
		]);
		await server.close();
	} finally {
		await files.rm(folder, { "force": true, "recursive": true });
	}
}
