/**
 * Runtime - Execute user code with shimmed Node.js globals
 *
 * ESM to CJS transformation is now handled during npm install by transform.ts
 * using esbuild-wasm. This runtime just executes the pre-transformed CJS code.
 */

import type { IExecuteResult } from "./runtime-interface";
import type { FsShim } from "./shims/fs";
import type { Process } from "./shims/process";
import type { PackageJson } from "./types/package-json";
import type { VirtualFS } from "./virtual-fs";
// eslint-disable-next-line ts/no-restricted-imports -- a program's fs: it needs all of Node's API and raw bytes, which util/fs leaves out
import * as disk from "node:fs";
import { isEntry } from "@brianjenkins94/util/env";
import * as acorn from "acorn";
import { resolve as resolveExports, imports as resolveImports } from "resolve.exports";
import ts from "typescript";
import { transformEsmToCjsSimple } from "./frameworks/code-transforms";
import assertShim from "./shims/assert";
import * as asyncHooksShim from "./shims/async_hooks";
import bufferShim from "./shims/buffer";
import * as childProcessShim from "./shims/child_process";
import { initChildProcess } from "./shims/child_process";
import * as chokidarShim from "./shims/chokidar";
import * as clusterShim from "./shims/cluster";
import * as cryptoShim from "./shims/crypto";
import * as dgramShim from "./shims/dgram";
import * as diagnosticsChannelShim from "./shims/diagnostics_channel";
import * as dnsShim from "./shims/dns";
import * as domainShim from "./shims/domain";
import * as esbuildShim from "./shims/esbuild";
import eventsShim from "./shims/events";
import { createFsShim } from "./shims/fs";
import * as fseventsShim from "./shims/fsevents";
import * as httpShim from "./shims/http";
import * as http2Shim from "./shims/http2";
import * as httpsShim from "./shims/https";
import * as inspectorShim from "./shims/inspector";
import * as moduleShim from "./shims/module";
import * as netShim from "./shims/net";
import * as osShim from "./shims/os";
import * as pathShim from "./shims/path";
import * as perfHooksShim from "./shims/perf_hooks";
import { createProcess } from "./shims/process";
import * as querystringShim from "./shims/querystring";
import * as readdirpShim from "./shims/readdirp";
import * as readlineShim from "./shims/readline";
import * as rollupShim from "./shims/rollup";
import streamShim from "./shims/stream";
import * as tlsShim from "./shims/tls";
import * as ttyShim from "./shims/tty";
import * as urlShim from "./shims/url";
import * as utilShim from "./shims/util";
import * as v8Shim from "./shims/v8";
import * as vmShim from "./shims/vm";

import * as workerThreadsShim from "./shims/worker_threads";
import * as wsShim from "./shims/ws";
import * as zlibShim from "./shims/zlib";
import { uint8ToBase64, uint8ToHex } from "./utils/binary-encoding";
import { simpleHash } from "./utils/hash";

// The editor's: an ES module, TypeScript's or JavaScript's, becomes CommonJS as TypeScript writes it, which keeps an
// export's local binding (the transform below loses `X` in `export const X = 1; X + 1`), and TypeScript loses its
// types. Its `if (isEntry(import.meta))` block drops out, inline tests and top-level await with it: a module that's
// imported is never the entry, as a bundle's isn't. What's left of import.meta is the transform's.
function forImport(code: string, filename: string): string {
	if (filename.endsWith(".cjs") || (!/\.[cm]?tsx?$/u.test(filename) && !/\b(?:import|export)\b/u.test(code))) {
		return code;
	}

	const dropEntry: ts.TransformerFactory<ts.SourceFile> = () => (sourceFile) => ts.factory.updateSourceFile(sourceFile, sourceFile.statements.filter((statement) => !(
		ts.isIfStatement(statement)
		&& ts.isCallExpression(statement.expression)
		&& ts.isIdentifier(statement.expression.expression)
		&& statement.expression.expression.text === "isEntry"
	)));

	return ts.transpileModule(code, {
		// (under a .mjs or .mts name, TypeScript keeps the module's ES syntax)
		"fileName": filename.replace(/\.m([jt]sx?)$/u, ".$1"),
		"compilerOptions": {
			"module": ts.ModuleKind.CommonJS,
			"target": ts.ScriptTarget.ESNext,
			"jsx": ts.JsxEmit.ReactJSX,
			"esModuleInterop": true
		},
		"transformers": {
			"before": [dropEntry]
		}
	}).outputText;
}

// A module's code as a function of what a module is given: an outer function sets them up, and an inner one runs the
// code, so its own let and const can shadow them. It's evaluated indirectly, in the global scope, so a module sees none
// of the runtime's variables.
function moduleFunction(code: string): (...given: unknown[]) => void {
	const wrapped = `(function($exports, $require, $module, $filename, $dirname, $process, $console, $importMeta, $dynamicImport) {
var exports = $exports;
var require = $require;
var module = $module;
var __filename = $filename;
var __dirname = $dirname;
var process = $process;
var console = $console;
var import_meta = $importMeta;
var __dynamicImport = $dynamicImport;
var global = globalThis;
globalThis.process = $process;
global.process = $process;
return (function() {
${code}
}).call(this);
})`;

	// eslint-disable-next-line no-eval -- running a module's code is the runtime's job
	return (0, eval)(wrapped) as (...given: unknown[]) => void;
}

/**
 * Walk an acorn AST recursively, calling the callback for every node.
 */
function isAstNode(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && typeof (value as Record<string, unknown>)["type"] === "string";
}

function walkAst(node: unknown, callback: (node: acorn.AnyNode) => void): void {
	if (!node || typeof node !== "object") {
		return;
	}

	const record = node as Record<string, unknown>;

	if (typeof record["type"] === "string") {
		callback(node as acorn.AnyNode);
	}

	const keys = Object.keys(record).filter((key) => key !== "type" && key !== "start" && key !== "end" && key !== "loc" && key !== "range");

	for (const key of keys) {
		const child = record[key];

		if (Array.isArray(child)) {
			for (const item of child) {
				if (isAstNode(item)) {
					walkAst(item, callback);
				}
			}
		} else if (isAstNode(child)) {
			walkAst(child, callback);
		}
	}
}

/**
 * Transform dynamic imports in code: import('x') -> __dynamicImport('x')
 * Regex-based fallback for when AST parsing fails.
 */
function transformDynamicImportsRegex(code: string): string {
	return code.replace(/(?<![.$\w])import\s*\(/gu, "__dynamicImport(");
}

/**
 * All-in-one ESM to CJS transform using AST.
 * Handles import/export declarations, import.meta, and dynamic imports in a single pass.
 * Falls back to regex-based transforms if acorn can't parse the code.
 */
function transformEsmToCjs(code: string, filename: string): string {
  // Quick check: does the code have any ESM-like patterns?
	const maybeEsm = /\bimport\b|\bexport\b/u.test(code);

	if (!maybeEsm) {
		return code;
	}

	try {
		return transformEsmToCjsAst(code, filename);
	} catch {
    // Acorn can't parse — fall back to regex transforms
		return transformEsmToCjsRegexFallback(code, filename);
	}
}

/**
 * AST-based ESM to CJS transform. Parses once with acorn, then:
 * 1. Replaces import.meta with import_meta (the wrapper-provided variable)
 * 2. Replaces dynamic import() with __dynamicImport()
 * 3. Transforms import/export declarations to require/exports
 *
 * Steps 1 & 2 use a deep AST walk (handles nodes inside functions/classes).
 * Step 3 re-parses the modified code via transformEsmToCjsSimple.
 */
function transformEsmToCjsAst(code: string, filename: string): string {
	const ast = acorn.parse(code, { "ecmaVersion": "latest", "sourceType": "module" });

  // Collect deep replacements: import.meta → import_meta, import() → __dynamicImport()
	const deepReplacements: [number, number, string][] = [];

	walkAst(ast, (node) => {
    // import.meta → import_meta (variable provided by module wrapper)
		if (node.type === "MetaProperty" && node.meta?.name === "import" && node.property?.name === "meta") {
			deepReplacements.push([node.start, node.end, "import_meta"]);
		}

    // import('x') → __dynamicImport('x')
		if (node.type === "ImportExpression") {
      // Replace just the 'import' keyword, preserving the (...) part
			deepReplacements.push([node.start, node.start + 6, "__dynamicImport"]);
		}
	});

  // Check for actual import/export declarations
	const hasImportDecl = ast.body.some((statement) => statement.type === "ImportDeclaration");
	const hasExportDecl = ast.body.some((statement) => statement.type?.startsWith("Export"));

  // Apply deep replacements from end to start (preserves earlier positions)
	let transformed = code;

	deepReplacements.sort((one, other) => other[0] - one[0]);
	for (const [start, end, replacement] of deepReplacements) {
		transformed = transformed.slice(0, start) + replacement + transformed.slice(end);
	}

  // Transform import/export declarations (re-parses the modified code)
	if (hasImportDecl || hasExportDecl) {
		transformed = transformEsmToCjsSimple(transformed);

		if (hasExportDecl) {
			transformed = "Object.defineProperty(exports, \"__esModule\", { value: true });\n" + transformed;
		}
	}

	return transformed;
}

/**
 * Regex-based fallback for ESM to CJS transform (when acorn can't parse).
 */
function transformEsmToCjsRegexFallback(code: string, filename: string): string {
	let transformed = code;

  // Replace import.meta (regex — may match in strings, but this is the fallback)
	transformed = transformed.replace(/\bimport\.meta\.url\b/gu, `"file://${filename}"`);
	transformed = transformed.replace(/\bimport\.meta\.dirname\b/gu, `"${pathShim.dirname(filename)}"`);
	transformed = transformed.replace(/\bimport\.meta\.filename\b/gu, `"${filename}"`);
	transformed = transformed.replace(/\bimport\.meta\b/gu, `({ url: "file://${filename}", dirname: "${pathShim.dirname(filename)}", filename: "${filename}" })`);

  // Replace dynamic imports
	transformed = transformDynamicImportsRegex(transformed);

  // Transform import/export (AST with its own regex fallback)
	const hasImport = /\bimport\s+[\w{*'"]/u.test(code);
	const hasExport = /\bexport\s+(?:default|const|let|var|function|class|\{|\*)/u.test(code);

	if (hasImport || hasExport) {
		transformed = transformEsmToCjsSimple(transformed);
		if (hasExport) {
			transformed = "Object.defineProperty(exports, \"__esModule\", { value: true });\n" + transformed;
		}
	}

	return transformed;
}

/**
 * Create a dynamic import function for a module context
 * Returns a function that wraps require() in a Promise
 */
function createDynamicImport(moduleRequire: RequireFunction): (specifier: string) => Promise<unknown> {
	// eslint-disable-next-line ts/require-await -- a module that fails to load rejects, as import() does
	return async (specifier: string): Promise<unknown> => {
		const mod = moduleRequire(specifier);

      // If the module has a default export or is already ESM-like, return as-is
		if (mod && typeof mod === "object" && ("default" in (mod) || "__esModule" in (mod))) {
			return mod;
		}

      // For CommonJS modules, wrap in an object with default export
      // This matches how dynamic import() handles CJS modules
		return {
			"default": mod,
			...(mod && typeof mod === "object"
				? mod
				: {})
		};
	};
}

export interface Module {
	"id": string;
	"filename": string;
	"exports": unknown;
	"loaded": boolean;
	"children": Module[];
	"paths": string[];
}

export interface RuntimeOptions {
	"cwd"?: string;
	"env"?: Record<string, string>;
	// The editor's: what was started, as Node's process.argv has it: ["node", <file>, …args]. So a package asked whether a
	// file is the entry (util's isEntry) answers as Node would.
	"argv"?: string[];
	"onConsole"?: (method: string, args: unknown[]) => void;
	"onStdout"?: (data: string) => void;
	"onStderr"?: (data: string) => void;
  // The editor's: a runtime that shares its page with the editor leaves the page's timers, Error and TextDecoder as
  // they are, so a package that needs Node's has to do without.
	"sharesPage"?: boolean;
  // The editor's: a package nothing in node_modules resolves (a bare specifier's, scope included), for a host that can
  // install it to, synchronously: true when it did, and the specifier is resolved again, once.
	"install"?: (name: string, fromDir: string) => boolean;
	// The editor's: a module the host has its own of, by what a program names it (node:test), as the file that is it.
	"modules"?: Record<string, string>;
}

export interface RequireFunction {
	(id: string): unknown;
	"resolve": (id: string) => string;
	"cache": Record<string, Module>;
}

/**
 * Create a basic string_decoder module
 */
function createStringDecoderModule() {
	class StringDecoder {
		public encoding: string;
		public constructor(encoding?: string) {
			this.encoding = encoding || "utf8";
		}

		public write(buffer: Uint8Array): string {
			return new TextDecoder(this.encoding).decode(buffer);
		}

		public end(buffer?: Uint8Array): string {
			if (buffer) {
				return this.write(buffer);
			}

			return "";
		}
	}

	return { "StringDecoder": StringDecoder };
}

/**
 * Create a basic timers module
 */
function createTimersModule() {
	return {
		"setTimeout": globalThis.setTimeout,
		"setInterval": globalThis.setInterval,
		"setImmediate": (fn: () => void) => setTimeout(fn, 0),
		"clearTimeout": globalThis.clearTimeout,
		"clearInterval": globalThis.clearInterval,
		"clearImmediate": globalThis.clearTimeout
	};
}

/**
 * Minimal prettier shim - just returns input unchanged
 * This is needed because prettier uses createRequire which conflicts with our runtime
 */
const prettierShim = {
	"format": (source: string, _options?: unknown) => Promise.resolve(source),
	"formatWithCursor": (source: string, _options?: unknown) => Promise.resolve({ "formatted": source, "cursorOffset": 0 }),
	"check": (_source: string, _options?: unknown) => Promise.resolve(true),
	"resolveConfig": () => Promise.resolve(null),
	"resolveConfigFile": () => Promise.resolve(null),
	"clearConfigCache": () => {
		// (the shim caches no config)
	},
	"getFileInfo": () => Promise.resolve({ "ignored": false, "inferredParser": null }),
	"getSupportInfo": () => Promise.resolve({ "languages": [], "options": [] }),
	"version": "3.0.0",
	"doc": {
		"builders": {},
		"printer": {},
		"utils": {}
	}
};

/**
 * Create a mutable copy of a module for packages that need to patch it
 * (e.g., Sentry needs to patch http.request/http.get)
 */
function makeMutable(mod: Record<string, unknown>): Record<string, unknown> {
	const mutable: Record<string, unknown> = {};

	for (const key of Object.keys(mod)) {
		mutable[key] = mod[key];
	}

	return mutable;
}

/**
 * Built-in modules registry
 */
const builtinModules: Record<string, unknown> = {
	"path": pathShim,
  // Make http/https mutable so packages like Sentry can patch them
	"http": makeMutable(httpShim),
	"https": makeMutable(httpsShim),
	"net": netShim,
	"events": eventsShim,
	"stream": streamShim,
	"buffer": bufferShim,
	"url": urlShim,
	"querystring": querystringShim,
	"util": utilShim,
	"tty": ttyShim,
	"os": osShim,
	"crypto": cryptoShim,
	"zlib": zlibShim,
	"dns": dnsShim,
	"child_process": childProcessShim,
	"assert": assertShim,
	"string_decoder": createStringDecoderModule(),
	"timers": createTimersModule(),
	"_http_common": {},
	"_http_incoming": {},
	"_http_outgoing": {},
  // New shims for Vite support
	"chokidar": chokidarShim,
	"ws": wsShim,
	"fsevents": fseventsShim,
	"readdirp": readdirpShim,
	"module": moduleShim,
	"perf_hooks": perfHooksShim,
	"worker_threads": workerThreadsShim,
	"esbuild": esbuildShim,
	"rollup": rollupShim,
	"v8": v8Shim,
	"readline": readlineShim,
	"tls": tlsShim,
	"http2": http2Shim,
	"cluster": clusterShim,
	"dgram": dgramShim,
	"vm": vmShim,
	"inspector": inspectorShim,
	"inspector/promises": inspectorShim,
	"async_hooks": asyncHooksShim,
	"domain": domainShim,
	"diagnostics_channel": diagnosticsChannelShim,
  // prettier uses createRequire which doesn't work in our runtime, so we shim it
	"prettier": prettierShim,
  // Some packages explicitly require 'console' (with Console constructor)
	"console": {
		...console,
		"Console": class Console {
			private readonly _stdout: { "write": (s: string) => void } | null;
			private readonly _stderr: { "write": (s: string) => void } | null;
			public constructor(options?: unknown, ...rest: unknown[]) {
        // Node's Console accepts (stdout, stderr) or { stdout, stderr }
				const opts = options as Record<string, unknown> | undefined;

				if (opts && typeof opts === "object" && "write" in opts) {
          // new Console(stdout, stderr) — first arg is stdout stream
					this._stdout = opts as unknown as { "write": (s: string) => void };
					this._stderr = (rest[0] as { "write": (s: string) => void }) || this._stdout;
				} else if (opts && typeof opts === "object" && "stdout" in opts) {
          // new Console({ stdout, stderr })
					this._stdout = opts.stdout as { "write": (s: string) => void } || null;
					this._stderr = (opts.stderr as { "write": (s: string) => void }) || this._stdout;
				} else {
					this._stdout = null;
					this._stderr = null;
				}
			}

			public log(...args: unknown[]) {
				this.print("out", args);
			}

			public error(...args: unknown[]) {
				this.print("err", args);
			}

			public warn(...args: unknown[]) {
				this.print("err", args);
			}

			public info(...args: unknown[]) {
				this.print("out", args);
			}

			public debug(...args: unknown[]) {
				this.print("out", args);
			}

			public trace(...args: unknown[]) {
				this.print("err", args);
			}

			public dir(obj: unknown) {
				this.print("out", [obj]);
			}

			public assert(value: unknown, ...args: unknown[]) {
				if (!value) {
					this.print("err", ["Assertion failed:", ...args]);
				}
			}

			public table(data: unknown) {
				this.print("out", [data]);
			}

			/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
			public time(_label?: string) {
				// (this Console keeps no timers)
			}

			public timeEnd(_label?: string) {
				// (this Console keeps no timers)
			}

			public timeLog(_label?: string) {
				// (this Console keeps no timers)
			}

			public clear() {
				// (a stream can't be cleared)
			}

			public count(_label?: string) {
				// (this Console keeps no counters)
			}

			public countReset(_label?: string) {
				// (this Console keeps no counters)
			}

			public group(..._args: unknown[]) {
				// (this Console doesn't indent groups)
			}

			public groupCollapsed(..._args: unknown[]) {
				// (this Console doesn't indent groups)
			}

			public groupEnd() {
				// (this Console doesn't indent groups)
			}
			/* eslint-enable ts/class-methods-use-this */

			private print(stream: "out" | "err", args: unknown[]) {
				const msg = args.map((arg) => (typeof arg === "string"
					? arg
					: JSON.stringify(arg))).join(" ") + "\n";
				const target = stream === "err"
					? this._stderr
					: this._stdout;

				if (target) {
					target.write(msg);
				} else if (stream === "err") {
					console.error(...args);
				} else {
					console.log(...args);
				}
			}
		}
	},
  // util/types is accessed as a subpath
	"util/types": utilShim.types,
  // path subpaths (our path shim is already POSIX-based)
	"path/posix": pathShim,
	"path/win32": pathShim.win32,
  // timers subpaths
	"timers/promises": {
		"setTimeout": (ms: number) => new Promise((resolve) => {
			setTimeout(resolve, ms);
		}),
		"setInterval": globalThis.setInterval,
		"setImmediate": (value?: unknown) => new Promise((resolve) => {
			setTimeout(resolve, 0, value);
		}),
		"scheduler": {
			"wait": (ms: number) => new Promise((resolve) => {
				setTimeout(resolve, ms);
			})
		}
	}
};

// What require answers itself, besides builtinModules: each a built-in of Node's.
const OWN_BUILT_INS = new Set([
	"fs",
	"fs/promises",
	"module",
	"process",
	"querystring",
	"url",
	"util"
]);

function isBuiltin(id: string): boolean {
	return builtinModules[id] !== undefined || OWN_BUILT_INS.has(id);
}

// Intercept rollup and esbuild - always use our shims
// These packages have native binaries that don't work in browser
// Intercept prettier - uses createRequire which doesn't work in our runtime
function interceptById(id: string): unknown {
	if (id === "rollup" || id.startsWith("rollup/") || id.startsWith("@rollup/")) {
		console.log("[runtime] Intercepted rollup:", id);

		return builtinModules["rollup"];
	}

	if (id === "esbuild" || id.startsWith("esbuild/") || id.startsWith("@esbuild/")) {
		console.log("[runtime] Intercepted esbuild:", id);

		return builtinModules["esbuild"];
	}

	if (id === "prettier" || id.startsWith("prettier/")) {
		return builtinModules["prettier"];
	}

	return undefined;
}

// Also check if resolved path is to rollup, esbuild, or prettier in node_modules
function interceptByPath(resolved: string): unknown {
	if (resolved.includes("/node_modules/rollup/")
		|| resolved.includes("/node_modules/@rollup/")) {
		return builtinModules["rollup"];
	}

	if (resolved.includes("/node_modules/esbuild/")
		|| resolved.includes("/node_modules/@esbuild/")) {
		return builtinModules["esbuild"];
	}

	if (resolved.includes("/node_modules/prettier/")) {
		return builtinModules["prettier"];
	}

	return undefined;
}

/**
 * Create a require function for a specific module context
 */
function createRequire(
	vfs: VirtualFS,
	fsShim: FsShim,
	process: Process,
	currentDir: string,
	moduleCache: Record<string, Module>,
	options: RuntimeOptions,
	processedCodeCache?: Map<string, string>
): RequireFunction {
  // Module resolution cache for faster repeated imports
	const resolutionCache = new Map<string, string | null>();

  // Package.json parsing cache
	const packageJsonCache = new Map<string, PackageJson | null>();

	const getParsedPackageJson = (pkgPath: string): PackageJson | null => {
		if (packageJsonCache.has(pkgPath)) {
			return packageJsonCache.get(pkgPath);
		}

		try {
			const content = vfs.readFileSync(pkgPath, "utf8");
			const parsed = JSON.parse(content) as PackageJson;

			packageJsonCache.set(pkgPath, parsed);

			return parsed;
		} catch {
			packageJsonCache.set(pkgPath, null);

			return null;
		}
	};

	// Helper to try resolving a path with extensions
	const tryResolveFile = (basePath: string): string | null => {
		// Try exact path first
		if (vfs.existsSync(basePath)) {
			const stats = vfs.statSync(basePath);

			if (stats.isFile()) {
				return basePath;
			}

			// Directory - look for index.js (the editor's: or index.ts)
			for (const index of ["index.js", "index.ts"]) {
				const indexPath = pathShim.join(basePath, index);

				if (vfs.existsSync(indexPath)) {
					return indexPath;
				}
			}
		}

		// Try with extensions
		const extensions = [".js", ".ts", ".json", ".node"];

		for (const ext of extensions) {
			const withExt = basePath + ext;

			if (vfs.existsSync(withExt)) {
				return withExt;
			}
		}

		return null;
	};

	// Apply browser field object remapping for a resolved file within a package
	const applyBrowserFieldRemap = (resolvedPath: string, pkg: PackageJson, pkgRoot: string): string | null => {
		if (!pkg.browser || typeof pkg.browser !== "object") {
			return resolvedPath;
		}

		const browserMap = pkg.browser;
		// Build relative path from package root (e.g., "./lib/node.js")
		const relPath = "./" + pathShim.relative(pkgRoot, resolvedPath);
		// Also check without extension for common patterns
		const relPathNoExt = relPath.replace(/\.(?:js|json|cjs|mjs)$/u, "");

		for (const key of [relPath, relPathNoExt]) {
			if (key in browserMap) {
				if (browserMap[key] === false) {
					return null; // Module excluded in browser
				}

				return tryResolveFile(pathShim.join(pkgRoot, browserMap[key]));
			}
		}

		return resolvedPath;
	};

	// Skip CJS stub files that just throw "cannot be imported with require()"
	// These are common in ESM-only packages (vitest, etc.)
	const isThrowingStub = (file: string): boolean => {
		if (!file.endsWith(".cjs")) {
			return false;
		}

		try {
			const content = vfs.readFileSync(file, "utf8");

			return content.trimStart().startsWith("throw ");
		} catch {
			return false; // proceed if we can't read
		}
	};

	// Resolve a package's exports field under one set of conditions
	const tryResolveExports = (pkg: PackageJson, pkgRoot: string, moduleId: string, conditions: Parameters<typeof resolveExports>[2]): string | null => {
		try {
			const resolved = resolveExports(pkg, moduleId, conditions);

			if (resolved && resolved.length > 0) {
				const [exportPath] = resolved;
				const fullExportPath = pathShim.join(pkgRoot, exportPath);
				const resolvedFile = tryResolveFile(fullExportPath);

				if (resolvedFile && !isThrowingStub(resolvedFile)) {
					return resolvedFile;
				}
			}
		} catch {
			// resolveExports throws if no match found, try next
		}

		return null;
	};

	// The package root's entry: browser (string form), then module, then main
	const tryResolveMain = (pkg: PackageJson, pkgRoot: string): string | null => {
		// Prefer browser field (string form) since we're running in a browser
		let main: string | undefined;

		if (typeof pkg.browser === "string") {
			main = pkg.browser;
		}

		if (!main && pkg.module) {
			// module field is used by ESM-only packages (e.g., estree-walker)
			main = pkg.module;
		}

		if (!main) {
			main = pkg.main || "index.js";
		}

		const mainPath = pathShim.join(pkgRoot, main);

		return tryResolveFile(mainPath);
	};

	// Helper to resolve from a node_modules directory
	const tryResolveFromNodeModules = (nodeModulesDir: string, moduleId: string): string | null => {
		// Determine the package name and root
		const parts = moduleId.split("/");
		const pkgName = parts[0].startsWith("@") && parts.length > 1
			? `${parts[0]}/${parts[1]}`  // Scoped package
			: parts[0];

		const pkgRoot = pathShim.join(nodeModulesDir, pkgName);
		const pkgPath = pathShim.join(pkgRoot, "package.json");

		// Check package.json first — it controls entry points (browser, main, exports)
		const pkg = getParsedPackageJson(pkgPath);

		if (pkg) {
			// Use resolve.exports to handle the exports field
			if (pkg.exports) {
				// Try require first, then import. Some packages have broken ESM builds (convex).
				// If the CJS entry throws "cannot be imported with require()", the loadModule
				// fallback will retry with the import condition.
				for (const conditions of [
					{ "require": true },
					{ "import": true }
				] as const) {
					const resolvedFile = tryResolveExports(pkg, pkgRoot, moduleId, conditions);

					if (resolvedFile) {
						return resolvedFile;
					}
				}
			}

			// If this is the package root (no sub-path), use browser/main/module entry
			if (pkgName === moduleId) {
				const resolvedMain = tryResolveMain(pkg, pkgRoot);

				if (resolvedMain) {
					return resolvedMain;
				}
			}
		}

		// Fall back to direct file/directory resolution (for sub-paths or packages without package.json)
		const fullPath = pathShim.join(nodeModulesDir, moduleId);
		const resolved = tryResolveFile(fullPath);

		if (resolved) {
			return resolved;
		}

		return null;
	};

	// Package imports: #something resolves via nearest package.json "imports" field
	const resolvePackageImport = (id: string, fromDir: string): string => {
		let searchDir = fromDir;

		while (searchDir !== "/") {
			const pkgPath = pathShim.join(searchDir, "package.json");
			const pkg = getParsedPackageJson(pkgPath);

			if (pkg?.imports) {
				try {
					const resolved = resolveImports(pkg, id, { "require": true });

					if (resolved && resolved.length > 0) {
						const fullPath = pathShim.join(searchDir, resolved[0]);

						if (vfs.existsSync(fullPath)) {
							return fullPath;
						}
					}
				} catch {
					// resolveImports throws if no match found
				}
			}

			searchDir = pathShim.dirname(searchDir);
		}

		throw new Error(`Cannot find module '${id}'`);
	};

	// Relative and absolute paths
	const resolvePath = (id: string, fromDir: string, cacheKey: string): string => {
		const resolved = id.startsWith("/")
			? id
			: pathShim.resolve(fromDir, id);

		// Try exact path
		if (vfs.existsSync(resolved)) {
			const stats = vfs.statSync(resolved);

			if (stats.isFile()) {
				resolutionCache.set(cacheKey, resolved);

				return resolved;
			}

			// Directory - look for index.js (the editor's: or index.ts)
			for (const index of ["index.js", "index.ts"]) {
				const indexPath = pathShim.join(resolved, index);

				if (vfs.existsSync(indexPath)) {
					resolutionCache.set(cacheKey, indexPath);

					return indexPath;
				}
			}
		}

		// Try with extensions
		const extensions = [".js", ".ts", ".json"];

		for (const ext of extensions) {
			const withExt = resolved + ext;

			if (vfs.existsSync(withExt)) {
				resolutionCache.set(cacheKey, withExt);

				return withExt;
			}
		}

		resolutionCache.set(cacheKey, null);
		throw new Error(`Cannot find module '${id}' from '${fromDir}'`);
	};

	const resolveModule = (id: string, fromDir: string, installed = false): string => {
		// Handle node: protocol prefix (Node.js 16+)
		if (id.startsWith("node:")) {
			id = id.slice(5);
		}

		// Built-in modules
		if (isBuiltin(id)) {
			return id;
		}

		if (id.startsWith("#")) {
			return resolvePackageImport(id, fromDir);
		}

		// Check resolution cache
		const cacheKey = `${fromDir}|${id}`;
		const cached = resolutionCache.get(cacheKey);

		if (cached !== undefined) {
			if (cached === null) {
				throw new Error(`Cannot find module '${id}'`);
			}

			return cached;
		}

		// (`.` and `..` are relative too, as Node has them: a folder's index, as `import { pipe } from "."` imports it)
		if (id === "." || id === ".." || id.startsWith("./") || id.startsWith("../") || id.startsWith("/")) {
			return resolvePath(id, fromDir, cacheKey);
		}

		// Node modules resolution
		let searchDir = fromDir;

		while (searchDir !== "/") {
			const nodeModulesDir = pathShim.join(searchDir, "node_modules");
			const resolved = tryResolveFromNodeModules(nodeModulesDir, id);

			if (resolved) {
				resolutionCache.set(cacheKey, resolved);

				return resolved;
			}

			searchDir = pathShim.dirname(searchDir);
		}

		// Try root node_modules as last resort
		const rootResolved = tryResolveFromNodeModules("/node_modules", id);

		if (rootResolved) {
			resolutionCache.set(cacheKey, rootResolved);

			return rootResolved;
		}

		// (nothing installed it: the host's to install, then resolved again, its package.json read afresh)
		const parts = id.split("/");
		const name = parts[0].startsWith("@") && parts.length > 1
			? parts[0] + "/" + parts[1]
			: parts[0];

		if (!installed && options.install?.(name, fromDir) === true) {
			packageJsonCache.clear();

			return resolveModule(id, fromDir, true);
		}

		resolutionCache.set(cacheKey, null);
		throw new Error(`Cannot find module '${id}'`);
	};

	const loadModule = (resolvedPath: string): Module => {
    // Return cached module
		if (moduleCache[resolvedPath]) {
			return moduleCache[resolvedPath];
		}

    // Create module object
		const module: Module = {
			"id": resolvedPath,
			"filename": resolvedPath,
			"exports": {},
			"loaded": false,
			"children": [],
			"paths": []
		};

    // Cache before loading to handle circular dependencies
		moduleCache[resolvedPath] = module;

    // Handle JSON files
		if (resolvedPath.endsWith(".json")) {
			const content = vfs.readFileSync(resolvedPath, "utf8");

			module.exports = JSON.parse(content);
			module.loaded = true;

			return module;
		}

    // Read and execute JS file
		const rawCode = vfs.readFileSync(resolvedPath, "utf8");
		const dirname = pathShim.dirname(resolvedPath);

    // Check processed code cache (useful for HMR when module cache is cleared but code hasn't changed)
    // Use a simple hash of the content for cache key to handle content changes
		const codeCacheKey = `${resolvedPath}|${simpleHash(rawCode)}`;
		let code = processedCodeCache?.get(codeCacheKey);

		if (!code) {
			code = rawCode;

      // Strip shebang line if present (e.g. #!/usr/bin/env node)
			if (code.startsWith("#!")) {
				code = code.slice(code.indexOf("\n") + 1);
			}

			code = forImport(code, resolvedPath);

      // Transform ESM to CJS if needed (for .mjs files or ESM that wasn't pre-transformed)
      // transformEsmToCjs uses AST to handle import/export, import.meta, and dynamic imports
      // It also handles already-CJS files safely (AST finds no ESM nodes → no-op)
			if (!resolvedPath.endsWith(".cjs")) {
				code = transformEsmToCjs(code, resolvedPath);
			}

      // Cache the processed code
			processedCodeCache?.set(codeCacheKey, code);
		}

    // Create require for this module
		const moduleRequire = createRequire(
			vfs,
			fsShim,
			process,
			dirname,
			moduleCache,
			options,
			processedCodeCache
		);

		moduleRequire.cache = moduleCache;

    // Create console wrapper
		const consoleWrapper = createConsoleWrapper(options.onConsole);

    // Execute module code
		try {
			const importMetaUrl = "file://" + resolvedPath;

			let fn;

			try {
				fn = moduleFunction(code);
			} catch (evalError) {
				const msg = evalError instanceof Error
					? evalError.message
					: String(evalError);

				throw new SyntaxError(`${msg} (in ${resolvedPath})`, { "cause": evalError });
			}

      // Create dynamic import function for this module context
			const dynamicImport = createDynamicImport(moduleRequire);

			fn(
				module.exports,
				moduleRequire,
				module,
				resolvedPath,
				dirname,
				process,
				consoleWrapper,
				{ "url": importMetaUrl, "dirname": dirname, "filename": resolvedPath },
				dynamicImport
			);

			module.loaded = true;
		} catch (error) {
      // Remove from cache on error
			delete moduleCache[resolvedPath];
      // Enhance runtime errors with the module path for easier debugging
			if (error instanceof Error && !error.message.includes("(in /")) {
				error.message = `${error.message} (in ${resolvedPath})`;
			}

			throw error;
		}

		return module;
	};

	const require: RequireFunction = (id: string): unknown => {
		if (options.modules?.[id] !== undefined) {
			return require(options.modules[id]);
		}

    // Handle node: protocol prefix (Node.js 16+)
		if (id.startsWith("node:")) {
			id = id.slice(5);
		}

    // Built-in modules
		if (id === "fs") {
			return fsShim;
		}

		if (id === "fs/promises") {
			return fsShim.promises;
		}

		if (id === "process") {
			return process;
		}

    // Special handling for 'module' - provide a working createRequire
		if (id === "module") {
			return {
				...moduleShim,
				"createRequire": (filenameOrUrl: string) => {
          // Convert file:// URL to path
					let fromPath = filenameOrUrl;

					if (filenameOrUrl.startsWith("file://")) {
						fromPath = filenameOrUrl.slice(7); // Remove 'file://'
            // Handle Windows-style file:///C:/ URLs (though unlikely in our env)
						if (fromPath.startsWith("/") && fromPath[2] === ":") {
							fromPath = fromPath.slice(1);
						}
					}

          // Get directory from the path
					const fromDir = pathShim.dirname(fromPath);
          // Return a require function that resolves from this directory
					const newRequire = createRequire(
						vfs,
						fsShim,
						process,
						fromDir,
						moduleCache,
						options
					);

					newRequire.cache = moduleCache;

					return newRequire;
				}
			};
		}

		if (builtinModules[id]) {
			return builtinModules[id];
		}

		const interceptedId = interceptById(id);

		if (interceptedId !== undefined) {
			return interceptedId;
		}

		const resolved = resolveModule(id, currentDir);

		// If resolved to a built-in name (shouldn't happen but safety check)
		if (builtinModules[resolved]) {
			return builtinModules[resolved];
		}

		const interceptedPath = interceptByPath(resolved);

		if (interceptedPath !== undefined) {
			return interceptedPath;
		}

		return loadModule(resolved).exports;
	};

	require.resolve = (id: string): string => {
		if (id === "fs" || id === "process" || builtinModules[id]) {
			return id;
		}

		return resolveModule(id, currentDir);
	};

	require.cache = moduleCache;

	return require;
}

/**
 * Create a console wrapper that can capture output
 */
function createConsoleWrapper(
	onConsole?: (method: string, args: unknown[]) => void
): Console {
	const wrapper = {
		"log": (...args: unknown[]) => {
			console.log(...args);
			onConsole?.("log", args);
		},
		"error": (...args: unknown[]) => {
			console.error(...args);
			onConsole?.("error", args);
		},
		"warn": (...args: unknown[]) => {
			console.warn(...args);
			onConsole?.("warn", args);
		},
		"info": (...args: unknown[]) => {
			console.info(...args);
			onConsole?.("info", args);
		},
		"debug": (...args: unknown[]) => {
			console.debug(...args);
			onConsole?.("debug", args);
		},
		"trace": (...args: unknown[]) => {
			console.trace(...args);
			onConsole?.("trace", args);
		},
		"dir": (obj: unknown) => {
			console.dir(obj);
			onConsole?.("dir", [obj]);
		},
		"time": console.time.bind(console),
		"timeEnd": console.timeEnd.bind(console),
		"timeLog": console.timeLog.bind(console),
		"assert": console.assert.bind(console),
		"clear": console.clear.bind(console),
		"count": console.count.bind(console),
		"countReset": console.countReset.bind(console),
		"group": console.group.bind(console),
		"groupCollapsed": console.groupCollapsed.bind(console),
		"groupEnd": console.groupEnd.bind(console),
		"table": console.table.bind(console)
	};

	return wrapper as unknown as Console;
}

/**
 * Set up a polyfilled TextDecoder that handles binary encodings
 */
function setupTextDecoderPolyfill(): void {
	const OriginalTextDecoder = globalThis.TextDecoder;

	class PolyfillTextDecoder {
		private readonly encoding: string;
		private readonly decoder: TextDecoder | null = null;

		public constructor(encoding = "utf-8", options?: TextDecoderOptions) {
			this.encoding = encoding.toLowerCase();

			// For valid text encodings, use the real TextDecoder
			const validTextEncodings = [
				"utf-8",
				"utf8",
				"utf-16le",
				"utf-16be",
				"utf-16",
				"ascii",
				"iso-8859-1",
				"latin1",
				"windows-1252"
			];

			if (validTextEncodings.includes(this.encoding)) {
				try {
					this.decoder = new OriginalTextDecoder(encoding, options);
				} catch {
					// Fall back to utf-8
					this.decoder = new OriginalTextDecoder("utf-8", options);
				}
			}
			// For binary encodings (base64, base64url, hex), decoder stays null
		}

		public get fatal(): boolean {
			return this.decoder?.fatal ?? false;
		}

		public get ignoreBOM(): boolean {
			return this.decoder?.ignoreBOM ?? false;
		}

		public decode(input?: BufferSource, options?: TextDecodeOptions): string {
			if (this.decoder) {
				return this.decoder.decode(input, options);
			}

			// Handle binary encodings manually
			if (!input) {
				return "";
			}

			const bytes = input instanceof ArrayBuffer
				? new Uint8Array(input)
				: new Uint8Array(input.buffer, input.byteOffset, input.byteLength);

			if (this.encoding === "base64") {
				return uint8ToBase64(bytes);
			}

			if (this.encoding === "base64url") {
				return uint8ToBase64(bytes).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/[=]/gu, "");
			}

			if (this.encoding === "hex") {
				return uint8ToHex(bytes);
			}

			// Fallback: decode as utf-8
			return new OriginalTextDecoder("utf-8").decode(input, options);
		}
	}

	globalThis.TextDecoder = PolyfillTextDecoder as unknown as typeof TextDecoder;
}

interface StackFrame {
	"fn": string;
	"file": string;
	"line": number;
	"col": number;
}

type CallSite = ReturnType<typeof createCallSite>;

interface V8ErrorConstructor {
	"captureStackTrace"?: (target: { "stack"?: unknown }, constructorOpt?: (...args: never[]) => unknown) => void;
	"prepareStackTrace"?: (error: unknown, callSites: CallSite[]) => unknown;
	"stackTraceLimit"?: number;
}

// Parse one line of a stack trace string into a structured frame
function parseStackLine(raw: string): StackFrame | null {
	const line = raw.trim();

	if (!line || line.startsWith("Error") || line.startsWith("TypeError")) {
		return null;
	}

	// Safari format: "functionName@file:line:col" or "@file:line:col". (the name runs to the line's last `@`, so the file
	// holds none)
	const safariMatch = /^(.*)@([^@\n\r\u2028\u2029]*?):(\d+):(\d+)$/u.exec(line);

	if (safariMatch) {
		return {
			"fn": safariMatch[1] || "",
			"file": safariMatch[2],
			"line": parseInt(safariMatch[3], 10),
			"col": parseInt(safariMatch[4], 10)
		};
	}

	// Chrome format: "at functionName (file:line:col)" or "at file:line:col"
	// eslint-disable-next-line regexp/no-super-linear-backtracking -- a stack line is the engine's, and short
	const chromeMatch = /^at\s+(?:(.+?)\s+\()?(.*?):(\d+):(\d+)\)?$/u.exec(line);

	if (chromeMatch) {
		return {
			"fn": chromeMatch[1] || "",
			"file": chromeMatch[2],
			"line": parseInt(chromeMatch[3], 10),
			"col": parseInt(chromeMatch[4], 10)
		};
	}

	return null;
}

// Parse a stack trace string into structured frames
function parseStack(stack: string): StackFrame[] {
	if (!stack) {
		return [];
	}

	const frames: StackFrame[] = [];
	const lines = stack.split("\n");

	for (const raw of lines) {
		const frame = parseStackLine(raw);

		if (frame !== null) {
			frames.push(frame);
		}
	}

	return frames;
}

// Create a mock CallSite object from a parsed frame
function createCallSite(frame: StackFrame) {
	return {
		"getFileName": () => frame.file || null,
		"getLineNumber": () => frame.line || null,
		"getColumnNumber": () => frame.col || null,
		"getFunctionName": () => frame.fn || null,
		"getMethodName": () => frame.fn || null,
		"getTypeName": () => null,
		"getThis": () => undefined,
		"getFunction": () => undefined,
		"getEvalOrigin": () => undefined,
		"isNative": () => false,
		"isConstructor": () => false,
		"isToplevel": () => !frame.fn,
		"isEval": () => false,
		"toString": () => (frame.fn
			? `${frame.fn} (${frame.file}:${frame.line}:${frame.col})`
			: `${frame.file}:${frame.line}:${frame.col}`)
	};
}

// Parse stack and create CallSite objects, used by both captureStackTrace and .stack getter
function buildCallSites(stack: string, constructorOpt?: (...args: never[]) => unknown) {
	const frames = parseStack(stack);
	let startIdx = 0;

	if (constructorOpt?.name) {
		startIdx = frames.findIndex((frame) => frame.fn === constructorOpt.name) + 1;
	}

	return frames.slice(startIdx).map(createCallSite);
}

/**
 * Polyfill V8's Error.captureStackTrace and Error.prepareStackTrace for Safari/WebKit.
 * Express's `depd` and other npm packages use these V8-specific APIs which don't
 * exist in Safari, causing "callSite.getFileName is not a function" errors.
 */
function setupStackTracePolyfill(): void {
	const v8Error = Error as unknown as V8ErrorConstructor;

	// Only polyfill if not already available (i.e., not V8/Chrome)
	if (typeof v8Error["captureStackTrace"] === "function") {
		return;
	}

	// Set a default stackTraceLimit so Math.max(10, undefined) doesn't produce NaN
	// (depd and other packages read this value)
	if (v8Error["stackTraceLimit"] === undefined) {
		v8Error["stackTraceLimit"] = 10;
	}

	// Symbol to store raw stack string, used by the .stack getter
	const stackSymbol = Symbol("rawStack");

	// Intercept .stack on Error.prototype so that packages using the V8 pattern
	// "Error.prepareStackTrace = fn; new Error().stack" also get CallSite objects.
	// In V8, reading .stack lazily triggers prepareStackTrace; Safari doesn't do this.
	// eslint-disable-next-line no-extend-native -- the V8 stack API is polyfilled on Error itself, for packages that use it
	Object.defineProperty(Error.prototype, "stack", {
		"get": function() {
			const rawStack = (this)[stackSymbol];

			if (rawStack !== undefined && typeof v8Error["prepareStackTrace"] === "function") {
				const callSites = buildCallSites(rawStack);

				try {
					return v8Error["prepareStackTrace"](this, callSites);
				} catch {
					return rawStack;
				}
			}

			return rawStack;
		},
		"set": function(value: string) {
			(this)[stackSymbol] = value;
		},
		"configurable": true,
		"enumerable": false
	});

	// Polyfill Error.captureStackTrace
	v8Error["captureStackTrace"] = function(target, constructorOpt) {
		// Temporarily clear prepareStackTrace to get the raw stack string
		// (otherwise our .stack getter would call prepareStackTrace recursively)
		const savedPrepare = v8Error["prepareStackTrace"];

		v8Error["prepareStackTrace"] = undefined;
		// eslint-disable-next-line unicorn/error-message -- only its stack is wanted, which a message would change
		const err = new Error();
		const rawStack = err.stack || "";

		v8Error["prepareStackTrace"] = savedPrepare;

		// If prepareStackTrace is set, provide structured call sites
		if (typeof savedPrepare === "function") {
			const callSites = buildCallSites(rawStack, constructorOpt);

			try {
				target.stack = savedPrepare(target, callSites);
			} catch (error) {
				console.warn("[almostnode] Error.prepareStackTrace threw:", error);
				target.stack = rawStack;
			}
		} else {
			target.stack = rawStack;
		}
	};
}

// The page's globals, for the Node.js ones that are polyfilled onto it
const pageGlobals = globalThis as unknown as Record<string, unknown>;

// Polyfill setImmediate/clearImmediate (Node.js globals not available in browsers)
function setupImmediatePolyfill(): void {
	if (typeof globalThis.setImmediate === "undefined") {
		pageGlobals["setImmediate"] = (fn: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(fn, 0, ...args);
		pageGlobals["clearImmediate"] = (id: number) => {
			clearTimeout(id);
		};
	}
}

// Patch setTimeout/setInterval to return Node.js-compatible Timeout objects
// Node.js timers return objects with .ref()/.unref()/.refresh()/.hasRef() methods
// Browser timers return plain numbers. Many npm packages (vitest, etc.) call .unref()
function setupTimerPolyfill(): void {
	if ((globalThis.setTimeout as unknown as Record<string, unknown>)["__patched"]) {
		return;
	}

	const origSetTimeout = globalThis.setTimeout.bind(globalThis);
	const origSetInterval = globalThis.setInterval.bind(globalThis);
	const origClearTimeout = globalThis.clearTimeout.bind(globalThis);
	const origClearInterval = globalThis.clearInterval.bind(globalThis);
	const wrapTimer = (id: ReturnType<typeof origSetTimeout>) => {
		const timer = {
			"_id": id,
			"ref": function() {
				return timer;
			},
			"unref": function() {
				return timer;
			},
			"hasRef": function() {
				return true;
			},
			"refresh": function() {
				return timer;
			},
			[Symbol.toPrimitive]: function() {
				return id;
			}
		};

		return timer;
	};

	const timerId = (timer: unknown) => (timer as Record<string, unknown> | null | undefined)?.["_id"] ?? timer;

	pageGlobals["setTimeout"] = Object.assign((...args: Parameters<typeof origSetTimeout>) => wrapTimer(origSetTimeout(...args)), { "__patched": true });
	pageGlobals["setInterval"] = Object.assign((...args: Parameters<typeof origSetInterval>) => wrapTimer(origSetInterval(...args)), { "__patched": true });
	pageGlobals["clearTimeout"] = (timer: unknown) => {
		origClearTimeout(timerId(timer) as Parameters<typeof origClearTimeout>[0]);
	};

	pageGlobals["clearInterval"] = (timer: unknown) => {
		origClearInterval(timerId(timer) as Parameters<typeof origClearInterval>[0]);
	};
}

// What `from` has that `target` lacks, put on it.
function fillIn(target: object, from: object): void {
	for (const [name, value] of Object.entries(from)) {
		if (!(name in target)) {
			Object.defineProperty(target, name, {
				"value": value,
				"writable": true,
				"configurable": true,
				"enumerable": true
			});
		}
	}
}

/**
 * Runtime class for executing code in virtual environment
 * Note: This class has sync methods for backward compatibility.
 * Use createRuntime() factory for IRuntime interface compliance.
 */
export class Runtime {
	private readonly vfs: VirtualFS;
	private readonly fsShim: FsShim;
	private readonly process: Process;
	private moduleCache: Record<string, Module> = {};
	private readonly options: RuntimeOptions;
	/** Cache for pre-processed code (after ESM transform) before eval */
	private readonly processedCodeCache = new Map<string, string>();

	// The editor's: with no VirtualFS, the runtime reads the disk through node:fs, with all of Node's API and raw bytes,
	// as a program's own fs does. In the editor, node:fs is the workspace's ZenFS.
	public constructor(vfs: VirtualFS = disk as unknown as VirtualFS, options: RuntimeOptions = {}) {
		this.vfs = vfs;
		// Create process first so we can get cwd for fs shim
		this.process = createProcess({
			"cwd": options.cwd || "/",
			"env": options.env,
			"argv": options.argv,
			"onStdout": options.onStdout,
			"onStderr": options.onStderr
		});
		// Create fs shim with cwd getter for relative path resolution
		this.fsShim = createFsShim(vfs, () => this.process.cwd());

		// The editor's: given no VirtualFS, what the shim lacks of Node's fs is the disk's own, as fs.promises.mkdtemp.
		// WARN: a relative path given one of those is the disk's, not the program's cwd: ZenFS's is `/`.
		if (vfs === disk as unknown) {
			fillIn(this.fsShim, disk);
			fillIn(this.fsShim.promises, disk.promises);
		}

		this.options = options;
		// The editor's: process.getBuiltinModule (Node 22.3), a built-in by its name as require gives it, and undefined for
		// anything else. util's isEntry reads node:fs through it.
		this.process.getBuiltinModule = (id: string): unknown => {
			const name = id.replace(/^node:/u, "");

			return isBuiltin(name)
				? this.requireFrom(this.process.cwd() + "/")(name)
				: undefined;
		};

		// Initialize child_process with VFS for bash command support
		initChildProcess(vfs);

		// Initialize file watcher shims with VFS
		chokidarShim.setVFS(vfs);
		readdirpShim.setVFS(vfs);

		// Initialize esbuild shim with VFS for file access
		esbuildShim.setVFS(vfs);

		if (options.sharesPage === true) {
			return;
		}

		setupImmediatePolyfill();
		setupTimerPolyfill();

		// Polyfill Error.captureStackTrace/prepareStackTrace for Safari/WebKit
		// (V8-specific API used by Express's depd and other npm packages)
		setupStackTracePolyfill();

		// Polyfill TextDecoder to handle base64/base64url/hex gracefully
		// (Some CLI tools incorrectly try to use TextDecoder for these)
		setupTextDecoderPolyfill();
	}

  /**
   * Execute code as a module (synchronous - backward compatible)
   */
	public execute(
		code: string,
		filename = "/index.js"
	): { "exports": unknown; "module": Module } {
		const dirname = pathShim.dirname(filename);

    // Write code to virtual file system
		this.vfs.writeFileSync(filename, code);

    // Create require function
		const require = createRequire(
			this.vfs,
			this.fsShim,
			this.process,
			dirname,
			this.moduleCache,
			this.options,
			this.processedCodeCache
		);

    // Create module object
		const module: Module = {
			"id": filename,
			"filename": filename,
			"exports": {},
			"loaded": false,
			"children": [],
			"paths": []
		};

    // Cache the module
		this.moduleCache[filename] = module;

    // Create console wrapper
		const consoleWrapper = createConsoleWrapper(this.options.onConsole);

    // Transform code the same way loadModule does
    // Strip shebang line if present (e.g. #!/usr/bin/env node)
		if (code.startsWith("#!")) {
			code = code.slice(code.indexOf("\n") + 1);
		}

    // Transform ESM to CJS if needed (AST-based, handles import.meta and dynamic imports too)
		if (!filename.endsWith(".cjs")) {
			code = transformEsmToCjs(code, filename);
		}

    // Execute code
		try {
			const importMetaUrl = "file://" + filename;

      // Create dynamic import function for this module context
			const dynamicImport = createDynamicImport(require);

			const fn = moduleFunction(code);

			fn(
				module.exports,
				require,
				module,
				filename,
				dirname,
				this.process,
				consoleWrapper,
				{ "url": importMetaUrl, "dirname": dirname, "filename": filename },
				dynamicImport
			);

			module.loaded = true;
		} catch (error) {
			delete this.moduleCache[filename];
			throw error;
		}

		return { "exports": module.exports, "module": module };
	}

	/**
	 * Execute code as a module (async version for IRuntime interface)
	 * Alias: executeSync() is the same as execute() for backward compatibility
	 */
	public executeSync = (code: string, filename?: string): { "exports": unknown; "module": Module } => this.execute(code, filename);

  /**
   * Execute code as a module (async - for IRuntime interface)
   */
	public async executeAsync(
		code: string,
		filename = "/index.js"
	): Promise<IExecuteResult> {
		return Promise.resolve(this.execute(code, filename));
	}

  /**
   * Run a file from the virtual file system (synchronous - backward compatible)
   */
	public runFile(filename: string): { "exports": unknown; "module": Module } {
		const code = this.vfs.readFileSync(filename, "utf8");

		return this.execute(code, filename);
	}

	/**
	 * Alias for runFile (backward compatibility)
	 */
	public runFileSync = (filename: string): { "exports": unknown; "module": Module } => this.runFile(filename);

  /**
   * Run a file from the virtual file system (async - for IRuntime interface)
   */
	public async runFileAsync(filename: string): Promise<IExecuteResult> {
		return Promise.resolve(this.runFile(filename));
	}

  /**
   * Clear the module cache
   */
  // The editor's: what `require` gives the file at `from`, as tsval asks for a program's package imports.
	public requireFrom(from: string): RequireFunction {
		const require = createRequire(
			this.vfs,
			this.fsShim,
			this.process,
			pathShim.dirname(from),
			this.moduleCache,
			this.options,
			this.processedCodeCache
		);

		require.cache = this.moduleCache;

		return require;
	}

	public clearCache(): void {
    // Clear contents in-place so closures that captured the reference still see the cleared cache
		for (const key of Object.keys(this.moduleCache)) {
			delete this.moduleCache[key];
		}
	}

  /**
   * Get the virtual file system
   */
	public getVFS(): VirtualFS {
		return this.vfs;
	}

  /**
   * Get the process object
   */
	public getProcess(): Process {
		return this.process;
	}

  /**
   * Create a REPL context that evaluates expressions and persists state.
   *
   * Returns an object with an `eval` method that:
   * - Returns the value of the last expression (unlike `execute` which returns module.exports)
   * - Persists variables between calls (`var x = 1` then `x` works)
   * - Has access to `require`, `console`, `process`, `Buffer` (same as execute)
   *
   * Security: The eval runs inside a Generator's local scope via direct eval,
   * NOT in the global scope. Only the runtime's own require/console/process are
   * exposed — the same sandbox boundary as execute(). Variables created in the
   * REPL are confined to the generator's closure and cannot leak to the page.
   *
   * Note: `const`/`let` are transformed to `var` so they persist across calls
   * (var hoists to the generator's function scope, const/let are block-scoped
   * to each eval call and would be lost).
   */
	public createREPL(): { "eval": (code: string) => unknown } {
		const require = createRequire(
			this.vfs,
			this.fsShim,
			this.process,
			"/",
			this.moduleCache,
			this.options,
			this.processedCodeCache
		);
		const consoleWrapper = createConsoleWrapper(this.options.onConsole);
		const { process } = this;
		const buffer = bufferShim.Buffer;

    // Use a Generator to maintain a persistent eval scope.
    // Generator functions preserve their local scope across yields, so
    // var declarations from eval() persist between calls. Direct eval
    // runs in the generator's scope (not global), providing isolation.
		const GeneratorFunction = Object.getPrototypeOf(function *() {
			// (only its constructor is wanted)
		}).constructor;
		const replGen = new GeneratorFunction(
			"require",
			"console",
			"process",
			"Buffer",
			`var __code, __result;
while (true) {
  __code = yield;
  try {
    __result = eval(__code);
    yield { value: __result, error: null };
  } catch (e) {
    yield { value: undefined, error: e };
  }
}`
		)(require, consoleWrapper, process, buffer);

		replGen.next(); // prime the generator

		return {
			"eval": function(code: string): unknown {
        // Transform const/let to var for persistence across REPL calls.
        // var declarations in direct eval are added to the enclosing function
        // scope (the generator), so they survive across yields.
				const transformed = code.replace(/^\s*(?:const|let)\s+/gmu, "var ");

        // Try as expression first (wrapping in parens), fall back to statement.
        // replGen.next(code) sends code to the generator, which evals it and
        // yields the result — so the result is in the return value of .next().
				const exprResult = replGen.next("(" + transformed + ")").value as { "value": unknown; "error": unknown };

				if (!exprResult.error) {
          // Advance past the wait-for-code yield so it's ready for next call
					replGen.next();

					return exprResult.value;
				}

        // Expression parse failed — advance past wait-for-code, then try as statement
				replGen.next();
				const stmtResult = replGen.next(transformed).value as { "value": unknown; "error": unknown };

				if (stmtResult.error) {
					replGen.next(); // advance past wait-for-code yield
					throw stmtResult.error;
				}

				replGen.next(); // advance past wait-for-code yield

				return stmtResult.value;
			}
		};
	}
}

/**
 * Create and execute code in a new runtime (synchronous - backward compatible)
 */
export function execute(
	code: string,
	vfs: VirtualFS,
	options?: RuntimeOptions
): { "exports": unknown; "module": Module } {
	const runtime = new Runtime(vfs, options);

	return runtime.execute(code);
}

// Re-export types
export type { IExecuteResult, IRuntime, IRuntimeOptions } from "./runtime-interface";

export default Runtime;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const files = await import("@brianjenkins94/util/fs");
	// (almostnode's paths are POSIX: on Windows, the temporary folder without its drive)
	const folder = (await files.mkdtemp(`${files.tmpdir()}/almostnode-`)).replaceAll("\\", "/").replace(/^[A-Za-z]:/u, "");

	try {
		disk.writeFileSync(`${folder}/pixel.bin`, new Uint8Array([0x89, 0x50, 0xFF, 0x00]));
		disk.writeFileSync(`${folder}/package.js`, [
			"const fs = require(\"fs\");",
			"const bytes = fs.readFileSync(__dirname + \"/pixel.bin\");",
			"fs.unlinkSync(__dirname + \"/pixel.bin\");",
			"module.exports = { \"bytes\": [...bytes], \"gone\": !fs.existsSync(__dirname + \"/pixel.bin\") };"
		].join("\n"));

		// A package given no VirtualFS reads the disk's bytes as they are, and can delete what it wrote.
		const { exports } = new Runtime(undefined, {
			"cwd": folder
		}).runFile(`${folder}/package.js`);

		assert.deepEqual(exports, {
			"bytes": [0x89, 0x50, 0xFF, 0x00],
			"gone": true
		});

		// As Run File loads a program's packages: requireFrom gives what the program's require would. An ES module runs as
		// TypeScript's CommonJS emit, an export's binding kept, and without its isEntry block, since it's imported; and
		// nothing can be spawned, as in the editor.
		disk.mkdirSync(`${folder}/node_modules/said`, { "recursive": true });
		disk.writeFileSync(`${folder}/node_modules/said/package.json`, JSON.stringify({ "name": "said", "main": "index.js" }));
		disk.writeFileSync(`${folder}/node_modules/said/index.js`, [
			"export const word = \"said\";",
			"export const twice = word + \" \" + word;",
			"function isEntry() { return true; }",
			"if (isEntry(import.meta)) { throw new Error(\"An imported module ran its inline tests.\"); }"
		].join("\n"));

		const program = new Runtime(undefined, {
			"cwd": folder,
			"argv": ["node", `${folder}/program.js`]
		}).requireFrom(`${folder}/program.js`);

		const said = program("said") as { "word": string; "twice": string };

		assert.deepEqual([said.word, said.twice], ["said", "said said"]);

		// So does one named .mjs. It sees none of the runtime's own variables, only what a module is given, and vm's
		// runInThisContext runs in the global scope, as Node's does.
		disk.writeFileSync(`${folder}/node_modules/said/esm.mjs`, [
			"import { runInThisContext } from \"vm\";",
			"export const word = \"said\";",
			"export const twice = word + \" \" + word;",
			"export const runtime = [typeof moduleCache, typeof vfs, typeof processedCodeCache, runInThisContext(\"typeof code\")];"
		].join("\n"));

		const esm = program("said/esm.mjs") as { "twice": string; "runtime": string[] };

		assert.equal(esm.twice, "said said");
		assert.ok(esm.runtime.every((type) => type === "undefined"));

		// A module loads once, however many others a program loads after it: its state is the one every require shares.
		disk.mkdirSync(`${folder}/many`);
		disk.writeFileSync(`${folder}/many/counter.js`, "globalThis.loads = (globalThis.loads ?? 0) + 1; module.exports = {};");

		for (let index = 0; index < 2001; index += 1) {
			disk.writeFileSync(`${folder}/many/${String(index)}.json`, "{}");
		}

		const many = new Runtime(undefined, { "cwd": folder }).requireFrom(`${folder}/program.js`);
		const counter = many("./many/counter.js");

		for (let index = 0; index < 2001; index += 1) {
			many(`./many/${String(index)}.json`);
		}

		assert.equal(many("./many/counter.js"), counter);
		assert.throws(() => (program("child_process") as typeof import("node:child_process")).execFileSync("git", ["status"]), { "code": "ENOSYS" });

		// A package asks the process what was started, and for a built-in by name, as util's isEntry does: Run File gives
		// the file it runs, and a built-in is what require gives.
		disk.writeFileSync(`${folder}/entry.js`, "module.exports = { \"entry\": process.argv[1], \"fs\": process.getBuiltinModule(\"node:fs\") === require(\"fs\"), \"url\": process.getBuiltinModule(\"url\") === require(\"url\"), \"package\": process.getBuiltinModule(\"acorn\") };");

		assert.deepEqual(new Runtime(undefined, {
			"cwd": folder,
			"argv": ["node", `${folder}/entry.js`]
		}).runFile(`${folder}/entry.js`).exports, {
			"entry": `${folder}/entry.js`,
			"fs": true,
			"url": true,
			"package": undefined
		});

		// What the shim lacks of Node's fs is the disk's own, as backlog's tests make a repository in a temporary folder.
		disk.writeFileSync(`${folder}/temporary.js`, "module.exports = require(\"fs\").promises.mkdtemp(__dirname + \"/made-\");");

		const made = await (new Runtime(undefined, {
			"cwd": folder
		}).runFile(`${folder}/temporary.js`).exports as Promise<string>);

		assert.equal(disk.statSync(made).isDirectory(), true);

		// assert's strict mode, as an inline test takes it: equal and deepEqual compare strictly.
		disk.writeFileSync(`${folder}/strict.js`, [
			"const { strict } = require(\"assert\");",
			"strict.deepEqual({ \"ran\": [0, 2] }, { \"ran\": [0, 2] });",
			"try { strict.equal(1, \"1\"); } catch (error) { module.exports = error.name; }"
		].join("\n"));

		assert.equal(new Runtime(undefined, {
			"cwd": folder
		}).runFile(`${folder}/strict.js`).exports, "AssertionError");

		// And assert itself, as a test imports it: its legacy equal and deepEqual compare loosely, as Node's do.
		disk.writeFileSync(`${folder}/legacy.js`, [
			"const assert = require(\"assert\");",
			"assert.equal(1, \"1\");",
			"assert.deepEqual({ \"ran\": [0, 2] }, { \"ran\": [\"0\", 2] });",
			"assert.notEqual(1, 2);",
			"try { assert.deepEqual({ \"ran\": [0] }, { \"ran\": [1] }); } catch (error) { module.exports = error.name; }"
		].join("\n"));

		assert.equal(new Runtime(undefined, {
			"cwd": folder
		}).runFile(`${folder}/legacy.js`).exports, "AssertionError");
	} finally {
		await files.rm(folder, { "recursive": true, "force": true });
	}
}
