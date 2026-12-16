/**
 * Node.js module shim
 * Provides basic module system functionality
 */

import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

export function createRequire(filename: string): (id: string) => unknown {
  // Return a require function that can be used by modules
	return function require(id: string): unknown {
		throw new Error(`Cannot find module '${id}' from '${filename}'`);
	};
}

export const builtinModules = [
	"assert",
	"assert/strict",
	"async_hooks",
	"buffer",
	"child_process",
	"cluster",
	"console",
	"constants",
	"crypto",
	"dgram",
	"diagnostics_channel",
	"dns",
	"dns/promises",
	"domain",
	"events",
	"fs",
	"fs/promises",
	"http",
	"http2",
	"https",
	"inspector",
	"inspector/promises",
	"module",
	"net",
	"os",
	"path",
	"path/posix",
	"path/win32",
	"perf_hooks",
	"process",
	"punycode",
	"querystring",
	"readline",
	"readline/promises",
	"repl",
	"stream",
	"stream/consumers",
	"stream/promises",
	"stream/web",
	"string_decoder",
	"sys",
	"timers",
	"timers/promises",
	"tls",
	"trace_events",
	"tty",
	"url",
	"util",
	"util/types",
	"v8",
	"vm",
	"wasi",
	"worker_threads",
	"zlib"
];

export function isBuiltin(moduleName: string): boolean {
  // Strip node: prefix if present
	const name = moduleName.startsWith("node:")
		? moduleName.slice(5)
		: moduleName;

	return builtinModules.includes(name);
}

export const _cache: Record<string, unknown> = {};
/* eslint-disable ts/naming-convention -- Node's own names. */
export const _extensions: Record<string, unknown> = {
	".js": () => {
		// (the runtime loads modules itself, not through these)
	},
	".json": () => {
		// (the runtime loads modules itself, not through these)
	},
	".node": () => {
		// (the runtime loads modules itself, not through these)
	}
};
/* eslint-enable ts/naming-convention */
export const _pathCache: Record<string, string> = {};

// (the runtime loads modules itself, not through these: they're here for what wraps them, as just-bash's defense in depth
// does)
export function _load(request: string, parent?: unknown, isMain?: boolean): unknown {
	throw new Error("Not yet implemented.");
}

export function _resolveFilename(request: string, parent?: unknown, isMain?: boolean): string {
	throw new Error("Not yet implemented.");
}

export function syncBuiltinESMExports(): void {
  // No-op in browser
}

// What a source map's mappings say: each segment's generated line and column, and where it came from.
type Entry = [number, number, string, number, number, string | undefined];

interface Payload { "sources": string[]; "sourceRoot"?: string; "names"?: string[]; "mappings": string }

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// A segment's fields, each a base64 VLQ: its low bit is the sign, and each digit's sixth bit says another follows.
function decoded(segment: string): number[] {
	const fields: number[] = [];
	let value = 0;
	let shift = 0;

	for (const character of segment) {
		const digit = BASE64.indexOf(character);

		value += (digit & 31) * 2 ** shift;
		shift += 5;

		if ((digit & 32) === 0) {
			fields.push(value % 2 === 1
				? -Math.floor(value / 2)
				: value / 2);
			value = 0;
			shift = 0;
		}
	}

	return fields;
}

// Node's module.SourceMap: a source map's entries, sorted as they're generated, and the one a generated position is
// in (findEntry, from 0), as a stack trace maps a line back. A segment with no source isn't an entry.
export class SourceMap {
	readonly #payload: Payload;
	readonly #entries: Entry[] = [];

	public constructor(payload: Payload) {
		this.#payload = payload;

		const sources = payload.sources.map((source) => (payload.sourceRoot ?? "") + source);
		let [source, originalLine, originalColumn, name] = [0, 0, 0, 0];

		payload.mappings.split(";").forEach((line, generatedLine) => {
			let generatedColumn = 0;

			for (const segment of line.split(",").filter((each) => each !== "")) {
				const fields = decoded(segment);

				generatedColumn += fields[0];

				if (fields.length >= 4) {
					source += fields[1];
					originalLine += fields[2];
					originalColumn += fields[3];
					name += fields[4] ?? 0;

					this.#entries.push([
						generatedLine,
						generatedColumn,
						sources[source],
						originalLine,
						originalColumn,
						fields.length > 4
							? payload.names?.[name]
							: undefined
					]);
				}
			}
		});
	}

	public get payload(): Payload {
		return this.#payload;
	}

	public findEntry(lineOffset: number, columnOffset: number): Record<string, unknown> {
		const before = (entry: Entry) => lineOffset < entry[0] || (lineOffset === entry[0] && columnOffset < entry[1]);
		let first = 0;
		let count = this.#entries.length;

		while (count > 1) {
			const step = Math.floor(count / 2);

			if (before(this.#entries[first + step])) {
				count = step;
			} else {
				first += step;
				count -= step;
			}
		}

		const entry = this.#entries[first];

		if (entry === undefined || (first === 0 && before(entry))) {
			return {};
		}

		return {
			"generatedLine": entry[0],
			"generatedColumn": entry[1],
			"originalSource": entry[2],
			"originalLine": entry[3],
			"originalColumn": entry[4],
			"name": entry[5]
		};
	}
}

// TypeScript as JavaScript, as playwright's engine.test.mjs strips engine.ts to run it in a page. It's TypeScript's emit,
// not Node's, so a type's place isn't kept as whitespace.
export function stripTypeScriptTypes(code: string): string {
	return ts.transpileModule(code, {
		"compilerOptions": { "target": ts.ScriptTarget.ESNext, "module": ts.ModuleKind.ESNext }
	}).outputText;
}

// The node_modules folders a module in `from` looks in, nearest first, as Node's are: jiti gives each module it runs
// these.
export function _nodeModulePaths(from: string): string[] {
	const parts = from.split("/").filter((part) => part !== "");
	const paths = parts.map((_, index) => parts.slice(0, parts.length - index)).filter((folder) => folder.at(-1) !== "node_modules").map((folder) => `/${folder.join("/")}/node_modules`);

	return [...paths, "/node_modules"];
}

// A module's record, as Node's Module makes one: jiti makes one for each module it runs. (The runtime keeps its own.)
function ModuleRecord(id = "", parent?: unknown) {
	this.id = id;
	this.path = id.includes("/")
		? id.slice(0, id.lastIndexOf("/")) || "/"
		: ".";
	this.exports = {};
	this.filename = null;
	this.loaded = false;
	this.children = [];
	this.paths = [];
	this.parent = parent;
}

export const Module = Object.assign(ModuleRecord, {
	"_nodeModulePaths": _nodeModulePaths,
	"createRequire": createRequire,
	"builtinModules": builtinModules,
	"isBuiltin": isBuiltin,
	"_cache": _cache,
	"_extensions": _extensions,
	"_pathCache": _pathCache,
	"_load": _load,
	"_resolveFilename": _resolveFilename,
	"syncBuiltinESMExports": syncBuiltinESMExports,
	"stripTypeScriptTypes": stripTypeScriptTypes,
	"SourceMap": SourceMap
});

export default Module;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const node = await import("node:module");

	// A map TypeScript writes, as the editor's coverage.ts test reads one: each position finds what Node's finds.
	const { sourceMapText } = ts.transpileModule("export function greet(name: string | null) {\n\tif (name === null) {\n\t\treturn \"nobody\";\n\t}\n\n\treturn \"hello \" + name;\n}\n", {
		"compilerOptions": { "sourceMap": true, "module": ts.ModuleKind.ESNext },
		"fileName": "greet.ts"
	});
	const payload = JSON.parse(sourceMapText) as Payload;
	const ours = new SourceMap(payload);
	const theirs = new node.SourceMap(payload as unknown as ConstructorParameters<typeof node.SourceMap>[0]);

	// (before the first entry, inside lines, past a line's end and past the map's)
	const positions = [
		[0, 0],
		[1, 4],
		[2, 9],
		[5, 1],
		[5, 30],
		[40, 0]
	];

	for (const [line, column] of positions) {
		assert.deepEqual(ours.findEntry(line, column), theirs.findEntry(line, column));
	}

	// Its built-ins are Node's, its subpaths' too: a bundler asks which imports it leaves to whoever runs the bundle. (all but
	// Node's internals, by an underscore, and those only node: names)
	assert.deepEqual(builtinModules, node.builtinModules.filter((name) => !name.startsWith("_") && !name.startsWith("node:")).sort());

	// Stripped, TypeScript runs as the JavaScript Node's strips it to.
	const greet = "export function greet(name: string | null): string {\n\treturn name ?? (\"nobody\" as string);\n}\n";

	for (const strip of [stripTypeScriptTypes, node.stripTypeScriptTypes]) {
		// eslint-disable-next-line no-new-func, ts/no-implied-eval -- the stripped code is the test's own.
		assert.equal(new Function(strip(greet).replace("export ", "") + "\nreturn greet(null);")(), "nobody");
	}

	// Module's loader methods are own and writable, as Node's are, so just-bash's defense in depth, as the editor's
	// terminal/session.ts test runs it, can wrap them.
	for (const name of ["_load", "_resolveFilename"]) {
		assert.equal(typeof Object.getOwnPropertyDescriptor(Module, name)?.value, typeof Object.getOwnPropertyDescriptor(node.Module, name)?.value, name);
	}
}
