/**
 * Runtime - Execute user code with shimmed Node.js globals
 *
 * ESM to CJS transformation is now handled during npm install by transform.ts
 * using esbuild-wasm. This runtime just executes the pre-transformed CJS code.
 */

import type { Files, FsShim } from "./shims/fs";
import type { Process } from "./shims/process";
import type { PackageJson } from "./types/package-json";
import assertShim from "node:assert";
import bufferShim from "node:buffer";
import eventsShim from "node:events";
// eslint-disable-next-line ts/no-restricted-imports -- a program's fs: it needs all of Node's API and raw bytes, which util/fs leaves out
import * as disk from "node:fs";
import * as path from "node:path";
import querystringShim from "node:querystring";
import streamShim from "node:stream";
import * as urlShim from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as acorn from "acorn";
import { resolve as resolveExports, imports as resolveImports } from "resolve.exports";
import ts from "typescript";
import * as asyncHooksShim from "./shims/async_hooks";
import * as childProcessShim from "./shims/child_process";
import * as clusterShim from "./shims/cluster";
import * as cryptoShim from "./shims/crypto";
import * as dgramShim from "./shims/dgram";
import * as diagnosticsChannelShim from "./shims/diagnostics_channel";
import * as dnsShim from "./shims/dns";
import * as domainShim from "./shims/domain";
import { createFsShim } from "./shims/fs";
import * as httpShim from "./shims/http";
import * as http2Shim from "./shims/http2";
import * as httpsShim from "./shims/https";
import * as inspectorShim from "./shims/inspector";
import { installed, installingDisk, setInstall } from "./shims/installs";
import * as moduleShim from "./shims/module";
import * as netShim from "./shims/net";
import * as osShim from "./shims/os";
import * as perfHooksShim from "./shims/perf_hooks";
import { createProcess, runTicks } from "./shims/process";
import * as readlineShim from "./shims/readline";
import { consumers as streamConsumers } from "./shims/stream";
import * as tlsShim from "./shims/tls";
import * as ttyShim from "./shims/tty";
import * as utilShim from "./shims/util";
import * as v8Shim from "./shims/v8";
import * as vmShim from "./shims/vm";
import * as wasiShim from "./shims/wasi";

import * as workerThreadsShim from "./shims/worker_threads";
import * as zlibShim from "./shims/zlib";
import { uint8ToBase64, uint8ToHex } from "./utils/binary-encoding";
import { simpleHash } from "./utils/hash";

// ajv 6's Ajv, reporting every error unless it's told not to.
function everyError(Ajv: object): object {
	const reporting = (options: unknown) => ({ "allErrors": true, ...options as object });

	return new Proxy(Ajv, {
		"construct": (target, [options, ...rest], newTarget) => Reflect.construct(target as new (...args: unknown[]) => object, [
			reporting(options),
			...rest
		], newTarget),
		"apply": (target, self, [options, ...rest]) => Reflect.apply(target as (...args: unknown[]) => unknown, self, [
			reporting(options),
			...rest
		])
	});
}

// JavaScript that parses as a function's body is CommonJS, as Node takes a file with no import or export statement:
// TypeScript's own, 9 MB, says import throughout, and parsing it takes 90 ms where transpiling it took 2 s.
function isScript(code: string): boolean {
	try {
		// eslint-disable-next-line no-new-func, ts/no-implied-eval -- parsed, not run
		return typeof new Function(code) === "function";
	} catch {
		return false;
	}
}

// The expressions a comma chain evaluates, in order.
function commas(expression: ts.Expression): ts.Expression[] {
	if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken) {
		return [
			...commas(expression.left),
			...commas(expression.right)
		];
	}

	return [expression];
}

// The super() a statement is, or a block of it alone.
function superCall(statement: ts.Statement | undefined): ts.CallExpression | undefined {
	const only = statement !== undefined && ts.isBlock(statement) && statement.statements.length === 1
		? statement.statements[0]
		: statement;

	return only !== undefined && ts.isExpressionStatement(only) && ts.isCallExpression(only.expression) && only.expression.expression.kind === ts.SyntaxKind.SuperKeyword
		? only.expression
		: undefined;
}

// A constructor's `super(t), this.stdout = n`, as minified code writes it, as a statement each, and a super() in each
// branch of an if, as ZenFS's SingleBufferStore has, as one whose arguments the condition picks: TypeScript puts a class's
// fields after a super() statement, and before everything else where it finds none, which throws before super runs.
const superAlone: ts.TransformerFactory<ts.SourceFile> = (context) => function(sourceFile) {
	const visit = (node: ts.Node): ts.Node => {
		if (ts.isConstructorDeclaration(node) && node.body !== undefined) {
			const statements = node.body.statements.flatMap(function(statement) {
				const either = ts.isIfStatement(statement)
					? [
							superCall(statement.thenStatement),
							superCall(statement.elseStatement)
						]
					: [];

				if (ts.isIfStatement(statement) && either.every((call) => call !== undefined)) {
					const [met, otherwise] = either.map((call) => ts.factory.createArrayLiteralExpression(call.arguments));

					return [
						ts.factory.createExpressionStatement(ts.factory.createCallExpression(either[0].expression, undefined, [
							ts.factory.createSpreadElement(ts.factory.createParenthesizedExpression(ts.factory.createConditionalExpression(statement.expression, undefined, met, undefined, otherwise)))
						]))
					];
				}

				if (!ts.isExpressionStatement(statement)) {
					return [statement];
				}

				const [first, ...rest] = commas(statement.expression);

				if (rest.length === 0 || !ts.isCallExpression(first) || first.expression.kind !== ts.SyntaxKind.SuperKeyword) {
					return [statement];
				}

				return [first, ...rest].map((expression) => ts.factory.createExpressionStatement(expression));
			});

			node = ts.factory.updateConstructorDeclaration(node, node.modifiers, node.parameters, ts.factory.updateBlock(node.body, statements));
		}

		return ts.visitEachChild(node, visit, context);
	};

	return ts.visitNode(sourceFile, visit) as ts.SourceFile;
};

// An ES module's own require, as @humanwhocodes/module-importer makes one with createRequire, renamed: the requires
// TypeScript writes for the module's imports are the wrapper's, not a const they'd reach before it's set.
const ownRequire: ts.TransformerFactory<ts.SourceFile> = (context) => function(sourceFile) {
	const declared = sourceFile.statements.some((statement) => (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === "require")) || (ts.isFunctionDeclaration(statement) && statement.name?.text === "require"));

	if (!declared) {
		return sourceFile;
	}

	const renamed = (): ts.Identifier => ts.factory.createIdentifier("require$own");
	const visit = (node: ts.Node): ts.Node => {
		if (ts.isIdentifier(node)) {
			return node.text === "require"
				? renamed()
				: node;
		}

		if (ts.isShorthandPropertyAssignment(node) && node.name.text === "require") {
			return ts.factory.createPropertyAssignment("require", renamed());
		}

		// (a property's name isn't the binding)
		const name = ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
			? node.name
			: undefined;

		return ts.visitEachChild(node, (child) => (child === name
			? child
			: visit(child)), context);
	};

	return ts.visitNode(sourceFile, visit) as ts.SourceFile;
};

// import() is the wrapper's `__dynamicImport`, which waits for a module still settling: TypeScript's CommonJS emit makes
// it a require, which can't, as ESLint's import() of its config is.
const dynamicImports: ts.TransformerFactory<ts.SourceFile> = (context) => function(sourceFile) {
	const visit = (node: ts.Node): ts.Node => {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			return ts.factory.createCallExpression(ts.factory.createIdentifier("__dynamicImport"), undefined, ts.visitNodes(node.arguments, visit, ts.isExpression).slice(0, 1));
		}

		return ts.visitEachChild(node, visit, context);
	};

	return ts.visitNode(sourceFile, visit) as ts.SourceFile;
};

// (an async generator function or method, as TypeScript reads one)
function isAsyncGenerator(node: ts.Node): node is ts.FunctionExpression | ts.FunctionDeclaration {
	return (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.asteriskToken !== undefined && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async) !== 0;
}

// An async generator function compiled down is a plain function, so each is given the prototype a native one has, by
// the module function's `__asyncGeneratorFunction`: code that reads %AsyncIteratorPrototype% off one, as Node's streams
// do (@zenfs/streams' readable.js), finds it. A declaration is given it where its scope starts, as it's hoisted there, and
// a default export with no name where it's exported.
const asyncGeneratorFunctions: ts.TransformerFactory<ts.SourceFile> = (context) => function(sourceFile) {
	const given = (expression: ts.Expression) => ts.factory.createCallExpression(ts.factory.createIdentifier("__asyncGeneratorFunction"), undefined, [expression]);

	const withDeclarations = (statements: ts.NodeArray<ts.Statement>): ts.Statement[] => [
		...statements.flatMap((statement) => (isAsyncGenerator(statement) && statement.name !== undefined
			? [
					ts.factory.createExpressionStatement(given(ts.factory.createIdentifier(statement.name.text)))
				]
			: [])),
		...statements
	];

	const visit = (node: ts.Node): ts.Node => {
		if (ts.isFunctionExpression(node) && isAsyncGenerator(node)) {
			return given(ts.visitEachChild(node, visit, context));
		}

		if (ts.isFunctionDeclaration(node) && isAsyncGenerator(node) && node.name === undefined) {
			const { asteriskToken, typeParameters, parameters, type, body } = ts.visitEachChild(node, visit, context);

			return ts.factory.createExportDefault(given(ts.factory.createFunctionExpression([
				ts.factory.createModifier(ts.SyntaxKind.AsyncKeyword)
			], asteriskToken, undefined, typeParameters, parameters, type, body)));
		}

		const visited = ts.visitEachChild(node, visit, context);

		if (ts.isBlock(visited)) {
			return ts.factory.updateBlock(visited, withDeclarations(visited.statements));
		}

		return visited;
	};

	const visited = ts.visitNode(sourceFile, visit) as ts.SourceFile;

	return ts.factory.updateSourceFile(visited, withDeclarations(visited.statements));
};

// The editor's: an ES module, TypeScript's or JavaScript's, becomes CommonJS as TypeScript writes it, which keeps an
// export's local binding (the transform below loses `X` in `export const X = 1; X + 1`), and TypeScript loses its
// types. Its `if (isEntry(import.meta))` block drops out, inline tests and top-level await with it: a module that's
// imported is never the entry, as a bundle's isn't. What's left of import.meta is the transform's. A module with async
// functions, CommonJS too, has them as TypeScript writes them for ES2016, generators stepped through then, so an
// AsyncLocalStorage store carries across their awaits (D-23); the syntax after ES2016 goes down with them, its class
// fields defined as the language defines them.
function isEsModule(code: string, filename: string): boolean {
	return !filename.endsWith(".cjs") && (/\.[cm]?tsx?$/u.test(filename) || (/\b(?:import|export)\b/u.test(code) && !isScript(code)));
}

// What an ES module needs settled before its code runs, as Node links one: what it imports statically, in order, and
// whether it awaits at its top level itself. (an import of types only is no import: TypeScript's emit drops it)
interface Linked { "imports": string[]; "awaits": boolean }

// A module's `if (isEntry(import.meta)) { … }`, its inline tests.
function isEntryBlock(statement: ts.Statement): boolean {
	return ts.isIfStatement(statement)
		&& ts.isCallExpression(statement.expression)
		&& ts.isIdentifier(statement.expression.expression)
		&& statement.expression.expression.text === "isEntry";
}

function linkedOf(code: string, filename: string, entry = false): Linked {
	const source = ts.createSourceFile(filename.replace(/\.m([jt]sx?)$/u, ".$1"), code, ts.ScriptTarget.Latest);
	const imports: string[] = [];
	let awaits = false;

	for (const statement of source.statements) {
		const from = (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) || (ts.isExportDeclaration(statement) && !statement.isTypeOnly)
			? statement.moduleSpecifier
			: undefined;

		if (from !== undefined && ts.isStringLiteral(from)) {
			imports.push(from.text);
		}
	}

	// (but not in its isEntry block, which drops out: an imported module is never the entry)
	function visit(node: ts.Node): void {
		if (awaits || ts.isFunctionLike(node)) {
			return;
		}

		if (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined)) {
			awaits = true;

			return;
		}

		ts.forEachChild(node, visit);
	}

	for (const statement of source.statements.filter((each) => entry || !isEntryBlock(each))) {
		visit(statement);
	}

	return { "imports": imports, "awaits": awaits };
}

// (kept with a module's compiled code, so code from the store says it too)
const LINKED = "// almostnode:linked ";

// How compiledOf compiles: raised when what it makes of a file changes, so the store compiles the file again.
const COMPILED = 4;

function linkedIn(code: string): Linked | undefined {
	return code.startsWith(LINKED)
		? JSON.parse(code.slice(LINKED.length, code.indexOf("\n"))) as Linked
		: undefined;
}

function forImport(code: string, filename: string, counting?: Counter["before"], entry = false): string {
	const esModule = isEsModule(code, filename);
	const awaits = /\basync\b/u.test(code);

	if (!esModule && !awaits && counting === undefined) {
		return code;
	}

	const dropEntry: ts.TransformerFactory<ts.SourceFile> = () => (sourceFile) => ts.factory.updateSourceFile(sourceFile, sourceFile.statements.filter((statement) => !isEntryBlock(statement)));

	return ts.transpileModule(code, {
		// (under a .mjs or .mts name, TypeScript keeps the module's ES syntax)
		"fileName": filename.replace(/\.m([jt]sx?)$/u, ".$1"),
		"compilerOptions": {
			"module": ts.ModuleKind.CommonJS,
			"target": awaits
				? ts.ScriptTarget.ES2016
				: ts.ScriptTarget.ESNext,
			"useDefineForClassFields": true,
			"jsx": ts.JsxEmit.ReactJSX,
			"esModuleInterop": true
		},
		"transformers": {
			"before": [
				...entry
					? []
					: [dropEntry],
				...counting === undefined
					? []
					: [counting],
				superAlone,
				dynamicImports,
				...esModule
					? [ownRequire]
					: [],
				...awaits
					? [asyncGeneratorFunctions]
					: []
			]
		}
	}).outputText;
}

// A module's code as a function of what a module is given: an outer function sets them up, and an inner one runs the
// code, so its own let and const can shadow them. It's evaluated indirectly, in the global scope, so a module sees none
// of the runtime's variables.
function moduleFunction(code: string, awaits = false): (...given: unknown[]) => unknown {
	const wrapped = `(function($exports, $require, $module, $filename, $dirname, $process, $console, $importMeta, $dynamicImport, $fetch, $WebSocket) {
var exports = $exports;
var require = $require;
var module = $module;
var __filename = $filename;
var __dirname = $dirname;
var process = $process;
var console = $console;
var __importMeta = $importMeta;
var __dynamicImport = $dynamicImport;
var fetch = $fetch;
var WebSocket = $WebSocket;
var global = globalThis;
var __asyncGeneratorFunction = (fn) => Object.setPrototypeOf(fn, Object.getPrototypeOf(async function* () {}));
globalThis.process = $process;
global.process = $process;
globalThis.console = $console;
return (${awaits ? "async " : ""}function() {
${code}
}).call(this);
})`;

	// eslint-disable-next-line no-eval -- running a module's code is the runtime's job
	return (0, eval)(wrapped) as (...given: unknown[]) => unknown;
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

// What TypeScript's CommonJS emit leaves of a module's ES syntax: import.meta, which becomes the wrapper's __importMeta,
// and import() in code TypeScript leaves as it is (dynamicImports rewrites it where TypeScript compiles), its
// __dynamicImport. A .cjs file is parsed as a script, as it may be sloppy code a module can't be, and has no
// import.meta, but its import() is the wrapper's too: jiti's lib/jiti.cjs imports what a TypeScript config imports. (code
// acorn can't parse is left as it is)
function afterEmit(code: string, filename: string): string {
	if (!code.includes("import")) {
		return code;
	}

	let ast: acorn.Program;

	try {
		ast = acorn.parse(code, {
			"ecmaVersion": "latest",
			"sourceType": filename.endsWith(".cjs")
				? "script"
				: "module"
		});
	} catch {
		return code;
	}

	const replacements: [number, number, string][] = [];

	walkAst(ast, (node) => {
		if (node.type === "MetaProperty" && node.meta?.name === "import" && node.property?.name === "meta") {
			replacements.push([node.start, node.end, "__importMeta"]);
		}

		if (node.type === "ImportExpression") {
			replacements.push([node.start, node.start + "import".length, "__dynamicImport"]);
		}
	});

	// (from the end, so each replacement leaves the earlier ones' offsets as they were)
	replacements.sort((one, other) => other[0] - one[0]);

	let transformed = code;

	for (const [start, end, replacement] of replacements) {
		transformed = transformed.slice(0, start) + replacement + transformed.slice(end);
	}

	return transformed;
}

/**
 * Create a dynamic import function for a module context
 * Returns a function that wraps require() in a Promise
 */
function createDynamicImport(moduleRequire: RequireFunction): (specifier: string) => Promise<unknown> {
	return async (given: string | URL): Promise<unknown> => {
		// (a URL as its href, as import() takes one, as ESLint imports its formatter)
		const specifier = String(given);
		const mod = moduleRequire(specifier);

		// (one still settling, as a module that awaits at its top level is, is imported once it has)
		await settlingOf(moduleRequire, specifier);

      // If the module has a default export or is already ESM-like, return as-is
		if (mod && typeof mod === "object" && ("default" in (mod) || "__esModule" in (mod))) {
			return mod;
		}

      // For CommonJS modules, wrap in an object with default export
      // This matches how dynamic import() handles CJS modules
		// (and what's set on a function it exports, as jiti's createJiti is, named as Node names it)
		return {
			"default": mod,
			...(mod !== null && (typeof mod === "object" || typeof mod === "function")
				? mod
				: {})
		};
	};
}

// A text's git blob id, as `git hash-object` names it.
function blobOidOf(text: string): string {
	const body = new TextEncoder().encode(text);
	const header = new TextEncoder().encode(`blob ${body.length}\0`);
	const bytes = new Uint8Array(header.length + body.length);

	bytes.set(header);
	bytes.set(body, header.length);

	return cryptoShim.createHash("sha1").update(bytes).digest("hex") as string;
}

// A module's code compiled, or as it was compiled before, kept by the file and its text, how compiledOf compiles it, and
// whether it's counted: a store that keeps compiled code across sessions has code a change to compiledOf would compile
// otherwise. One that's the program (`entry`) keeps its isEntry block.
function compiledFor(path: string, text: string, options: RuntimeOptions, cache: Compiled | undefined, entry: boolean): string {
	// (a data: URL is no file of the host's to count)
	const counter = path.startsWith("data:")
		? undefined
		: options.counting?.(path);
	const key = `${path}|${simpleHash(text)}|${COMPILED}${counter === undefined
		? ""
		: "|counted"}${entry
		? "|entry"
		: ""}`;
	let code = cache?.get(key);

	if (!code) {
		code = compiledOf(text, path, counter, entry);
		cache?.set(key, code);
	}

	return code;
}

// A counted module's lines go in front of its code, after its "use strict", which is a directive only where it's first.
function countedFrom(emitted: string, prelude: string): string {
	const strict = /^(["'])use strict\1;?\n/u.exec(emitted)?.[0] ?? "";

	return strict + prelude + "\n" + emitted.slice(strict.length);
}

// A module's code as the runtime runs it: TypeScript's CommonJS emit of an ES module, with what it links first, and with
// a counter on each statement where the host counts it.
function compiledOf(rawCode: string, filename: string, counter?: Counter, entry = false): string {
	// (a shebang line isn't JavaScript)
	const code = rawCode.startsWith("#!")
		? rawCode.slice(rawCode.indexOf("\n") + 1)
		: rawCode;
	const linked = isEsModule(code, filename)
		? linkedOf(code, filename, entry)
		: undefined;
	const compiled = afterEmit(forImport(code, filename, counter?.before, entry), filename);
	const emitted = counter === undefined
		? compiled
		: countedFrom(compiled, counter.prelude(blobOidOf(rawCode)));
	// (what it imports that its emit still requires: TypeScript drops an import whose names are only types)
	const imports = linked?.imports.filter((specifier) => emitted.includes(`require(${JSON.stringify(specifier)})`) || emitted.includes(`require('${specifier}')`)) ?? [];

	return imports.length > 0 || linked?.awaits === true
		? LINKED + JSON.stringify({ "imports": imports, "awaits": linked.awaits } satisfies Linked) + "\n" + emitted
		: emitted;
}

// A file: URL's path, however many slashes it's written with, a drive's kept.
function pathOfFileUrl(url: string): string {
	const path = decodeURIComponent(url.slice("file:".length).replace(/^\/+/u, ""));

	return /^[A-Za-z]:\//u.test(path)
		? path
		: "/" + path;
}

// What a cache didn't find, forgotten, so it's looked for again.
function forgetMisses(...caches: Map<string, unknown>[]): void {
	for (const cache of caches) {
		for (const [key, value] of cache) {
			if (value === null) {
				cache.delete(key);
			}
		}
	}
}

// What a resolved module is as a URL, as import.meta.resolve gives it: a file's file: URL, a built-in's node: one.
function urlOf(resolved: string): string {
	if (resolved.startsWith("/")) {
		return `file://${resolved}`;
	}

	return resolved.startsWith("data:")
		? resolved
		: `node:${resolved}`;
}

// A module's code, run once what it links has settled. An ES module's imports load first, in order, as Node links one.
// One still settling holds this one's code back until it has, and a module that awaits at its top level settles as its
// code ends: its importers, and an import() of it, wait for it. A require of it doesn't, where Node's throws
// ERR_REQUIRE_ASYNC_MODULE.
function evaluate(module: Module, run: () => unknown, linked: Linked | undefined, moduleRequire: RequireFunction, failed: () => void): void {
	const settling = (linked?.imports ?? []).map(function(specifier) {
		moduleRequire(specifier);

		return settlingOf(moduleRequire, specifier);
	}).filter((each) => each !== undefined);

	if (settling.length === 0 && linked?.awaits !== true) {
		run();
		module.loaded = true;

		return;
	}

	module.settling = (async function() {
		for (const each of settling) {
			await each;
		}

		await run();
		module.loaded = true;
	})();
	module.settling.catch(failed);
}

export interface Module {
	"id": string;
	"filename": string;
	"exports": unknown;
	"loaded": boolean;
	"children": Module[];
	"paths": string[];
	// (an ES module that awaits at its top level, or imports one that does, until its code has run)
	"settling"?: Promise<void>;
}

// What a module a require loaded is still settling, if it is. (a built-in, or one a hook answers, isn't)
function settlingOf(moduleRequire: RequireFunction, specifier: string): Promise<void> | undefined {
	try {
		return moduleRequire.cache[moduleRequire.resolve(specifier)]?.settling;
	} catch {
		return undefined;
	}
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
	// The editor's: called as the program calls process.exit, before almostnode throws to stop it. What it throws stops it
	// instead, as tsval's Halt does, which no catch of the program's takes.
	"onExit"?: (code: number) => void;
  // The editor's: a package nothing in node_modules resolves (a bare specifier's, scope included), for a host that can
  // install it to, synchronously: true when it did, and the specifier is resolved again, once.
	"install"?: (name: string, fromDir: string) => boolean;
	// The editor's: a module the host has its own of, by what a program names it (node:test), as the file that is it.
	"modules"?: Record<string, string>;
	// The editor's: where a module's code is kept once it's made ready to run, by its path and a hash of its text, so the
	// runtime of a run after this one doesn't make it again. This runtime's own Map, without.
	"compiled"?: Compiled;
	// The editor's: what a module is given for what it requires, by the folder it's in (a package's, where it's one of a
	// package's), in place of `loaded`: the host's own fs for a package, say. Undefined gives it `loaded`.
	"required"?: (id: string, from: string, loaded: unknown) => unknown;
	// The editor's: the fetch and the WebSocket a module calls, by the folder it's in. What's undefined is the realm's.
	"globalsFor"?: (from: string) => Partial<Pick<typeof globalThis, "fetch" | "WebSocket">> | undefined;
	// The editor's: what counts a module's statements as it runs, for a file it asks that of, so a run keeps what the
	// workspace's modules ran where they ran here and not in tsval (F-42).
	"counting"?: (filename: string) => Counter | undefined;
}

// A transformer that puts a counter on each statement, and the lines in front of the compiled module that count them,
// given its text's git blob id.
export interface Counter { "before": ts.TransformerFactory<ts.SourceFile>; "prelude": (version: string) => string }

export interface Compiled { "get": (key: string) => string | undefined; "set": (key: string, code: string) => void }

export interface RequireFunction {
	(id: string): unknown;
	"resolve": (id: string) => string;
	"cache": Record<string, Module>;
	"extensions": Record<string, unknown>;
}

// A loader for a file of an extension that isn't a module's own, as a program puts in require.extensions: Node's runs it
// in place of compiling the file.
type Loader = (module: Module, filename: string) => void;

const OWN_EXTENSIONS = new Set([
	".js",
	".cjs",
	".mjs",
	".ts",
	".cts",
	".mts",
	".tsx",
	".jsx",
	".json",
	".node"
]);

// A resolve hook, as node:module's registerHooks takes it: what a specifier names, as a URL, or what the next hook (in
// the end, the runtime's own resolution) makes of it. A program's hooks are its runtime's, kept with its module cache.
type ResolveHook = (specifier: string, context: { "parentURL"?: string }, next: (specifier: string, context?: { "parentURL"?: string }) => { "url": string }) => { "url": string; "shortCircuit"?: boolean };

const HOOKS = new WeakMap<Record<string, Module>, ResolveHook[]>();

function hooksOf(moduleCache: Record<string, Module>): ResolveHook[] {
	if (!HOOKS.has(moduleCache)) {
		HOOKS.set(moduleCache, []);
	}

	return HOOKS.get(moduleCache);
}

// What a specifier names: a file: URL its file's path.
function pathOf(specifier: string): string {
	return specifier.startsWith("file://")
		? decodeURIComponent(new URL(specifier).pathname)
		: specifier;
}

// A data: URL's text, as a module's source: percent-encoded, or base64.
function dataText(url: string): string {
	const comma = url.indexOf(",");
	const body = url.slice(comma + 1);

	return url.slice(0, comma).endsWith(";base64")
		? new TextDecoder().decode(Uint8Array.from(atob(body), (character) => character.charCodeAt(0)))
		: decodeURIComponent(body);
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
		"setImmediate": globalThis.setImmediate ?? immediate,
		"clearTimeout": globalThis.clearTimeout,
		"clearInterval": globalThis.clearInterval,
		"clearImmediate": globalThis.clearImmediate ?? clearImmediate
	};
}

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

const pathShim = path.posix;

// What node:events has beside its class, once and on among them, is listed, as Node lists it: unenv's, the editor's, are
// static getters, which an import() of the module, made of the names it lists, would leave out.
for (const name of [
	"on",
	"once",
	"getEventListeners",
	"getMaxListeners",
	"setMaxListeners",
	"addAbortListener",
	"EventEmitter",
	"EventEmitterAsyncResource"
]) {
	const had = Object.getOwnPropertyDescriptor(eventsShim, name);

	if (had?.configurable === true) {
		Object.defineProperty(eventsShim, name, { ...had, "enumerable": true });
	}
}

// Node's base64url, on a Buffer without it, as unenv's, the editor's, is. Its base64 reads base64url already, since its
// decoder takes - and _, so written it's base64 with + and / as - and _, and no padding.
function withBase64url(BufferClass: typeof Buffer): void {
	if (BufferClass.isEncoding("base64url")) {
		return;
	}

	type Call = (...values: unknown[]) => unknown;

	const named = (encoding: unknown) => typeof encoding === "string" && encoding.toLowerCase() === "base64url";
	const wrap = (calls: object, name: string, around: (original: Call, self: unknown, values: unknown[]) => unknown) => {
		const original = Reflect.get(calls, name) as Call;

		Reflect.set(calls, name, function(this: unknown, ...values: unknown[]) {
			return around(original, this, values);
		});
	};

	const asBase64 = (original: Call, self: unknown, values: unknown[]) => Reflect.apply(original, self, values.map((each) => (named(each)
		? "base64"
		: each)));

	wrap(BufferClass, "from", asBase64);
	wrap(BufferClass, "byteLength", asBase64);
	wrap(BufferClass.prototype, "write", asBase64);
	wrap(BufferClass, "isEncoding", (original, self, [encoding]) => named(encoding) || Reflect.apply(original, self, [encoding]));
	wrap(BufferClass.prototype, "toString", function(original, self, [encoding, ...range]) {
		if (!named(encoding)) {
			return Reflect.apply(original, self, [encoding, ...range]);
		}

		return (Reflect.apply(original as (...values: unknown[]) => string, self, ["base64", ...range])).replaceAll("+", "-").replaceAll("/", "_").replace(/[=]+$/u, "");
	});
}

withBase64url(Buffer);

// (a program reads Buffer as a global, as Node gives it one)
if (Reflect.get(globalThis, "Buffer") === undefined) {
	Reflect.set(globalThis, "Buffer", Buffer);
}

// Node's buffer.resolveObjectURL, which unenv's, the editor's, only stubs: a browser can't read a blob URL back
// synchronously, so each blob URL.createObjectURL makes here is kept until it's revoked, for it to give.
const objectURLs = new Map<string, Blob>();
const createObjectURL = URL.createObjectURL.bind(URL);
const revokeObjectURL = URL.revokeObjectURL.bind(URL);

URL.createObjectURL = function(object: Blob) {
	const url = createObjectURL(object);

	objectURLs.set(url, object);

	return url;
};

URL.revokeObjectURL = function(url: string) {
	objectURLs.delete(url);
	revokeObjectURL(url);
};

function resolveObjectURL(url: string): Blob | undefined {
	return objectURLs.get(url);
}

// (unenv's buffer.isUtf8 throws, and ws validates every text frame with it)
function isUtf8(input: ArrayBuffer | NodeJS.TypedArray): boolean {
	try {
		new TextDecoder("utf-8", { "fatal": true }).decode(input);

		return true;
	} catch {
		return false;
	}
}

// Node's stream/web: the browser's own web streams, which are Node's.
const WEB_STREAMS = [
	"ReadableStream",
	"ReadableStreamDefaultReader",
	"ReadableStreamBYOBReader",
	"ReadableStreamBYOBRequest",
	"ReadableByteStreamController",
	"ReadableStreamDefaultController",
	"TransformStream",
	"TransformStreamDefaultController",
	"WritableStream",
	"WritableStreamDefaultWriter",
	"WritableStreamDefaultController",
	"ByteLengthQueuingStrategy",
	"CountQueuingStrategy",
	"TextEncoderStream",
	"TextDecoderStream",
	"CompressionStream",
	"DecompressionStream"
];

function webStreams(): Record<string, unknown> {
	return Object.fromEntries(WEB_STREAMS.filter((name) => name in globalThis).map(function(name) {
		return [
			name,
			Reflect.get(globalThis, name)
		];
	}));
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
	"buffer": { ...bufferShim, "resolveObjectURL": resolveObjectURL, "isUtf8": isUtf8 },
	"url": urlShim,
	"querystring": querystringShim,
	"util": utilShim,
	"tty": ttyShim,
	"os": osShim,
	"crypto": cryptoShim,
	"zlib": zlibShim,
	"dns": dnsShim,
	"dns/promises": dnsShim.promises,
	"stream/consumers": streamConsumers,
	"stream/promises": streamShim.promises,
	"stream/web": webStreams(),
	"child_process": childProcessShim,
	"assert": assertShim,
	"string_decoder": createStringDecoderModule(),
	"timers": createTimersModule(),
	"_http_common": {},
	"_http_incoming": {},
	"_http_outgoing": {},
	"module": moduleShim,
	"perf_hooks": perfHooksShim,
	"worker_threads": workerThreadsShim.default,
	"v8": v8Shim,
	"readline": readlineShim,
	"tls": tlsShim,
	"http2": http2Shim,
	"cluster": clusterShim,
	"dgram": dgramShim,
	"vm": vmShim,
	"wasi": wasiShim.default,
	"inspector": inspectorShim,
	"inspector/promises": inspectorShim,
	"async_hooks": asyncHooksShim,
	"domain": domainShim,
	"diagnostics_channel": diagnosticsChannelShim,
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
					this._stdout = opts["stdout"] as { "write": (s: string) => void } || null;
					this._stderr = (opts["stderr"] as { "write": (s: string) => void }) || this._stdout;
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
	"assert/strict": (assertShim).strict,
  // path subpaths (our path shim is already POSIX-based)
	"path/posix": pathShim,
	"path/win32": pathShim.win32,
  // timers subpaths
	"timers/promises": {
		"setTimeout": (ms: number, value?: unknown) => new Promise((resolve) => {
			setTimeout(resolve, ms, value);
		}),
		"setInterval": globalThis.setInterval,
		"setImmediate": (value?: unknown) => new Promise((resolve) => {
			(globalThis.setImmediate ?? immediate)(resolve, value);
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
	"constants",
	"fs",
	"fs/promises",
	"module",
	"process",
	"querystring",
	"url",
	"util"
]);

// A module that isn't there, as Node says it: by its code, which a package's optional require looks for (eslint-plugin-es-x's,
// of typescript), to tell a module that's absent from one that failed to load.
function notFound(message: string): Error {
	return Object.assign(new Error(message), { "code": "MODULE_NOT_FOUND" });
}

function isBuiltin(id: string): boolean {
	return builtinModules[id] !== undefined || OWN_BUILT_INS.has(id);
}

interface ResolverCaches { "resolution": Map<string, string | null>; "packageJson": Map<string, PackageJson | null>; "nodeModules": Map<string, string | null>; "folders": Map<string, true | null> }

// What a runtime's modules have resolved, shared by them all, as Node's is, keyed by their module cache: a module with
// its own would walk the same node_modules again, and each path a walk tries and doesn't find is an exception in ZenFS.
// ESLint's config loads about 2,000 modules, and with a cache of each module's own took over 10 minutes in the editor.
const resolverCaches = new WeakMap<Record<string, Module>, ResolverCaches>();

/**
 * Create a require function for a specific module context
 */
function createRequire(
	vfs: Files,
	fsShim: FsShim,
	process: Process,
	currentDir: string,
	moduleCache: Record<string, Module>,
	options: RuntimeOptions,
	processedCodeCache?: Compiled
): RequireFunction {
	if (!resolverCaches.has(moduleCache)) {
		resolverCaches.set(moduleCache, {
			"resolution": new Map(),
			"packageJson": new Map(),
			"nodeModules": new Map(),
			"folders": new Map()
		});
	}

	const { "resolution": resolutionCache, "packageJson": packageJsonCache, "nodeModules": nodeModulesCache, "folders": foldersCache } = resolverCaches.get(moduleCache);

	// Whether there's a file or folder at a path, its miss's exception kept without a stack: a resolution tries a dozen
	// paths for each module, and the editor's disk (ZenFS) answers each miss with an exception that captures three, about
	// 30 µs, and ESLint's config loads 3,264 modules.
	const exists = (path: string): boolean => {
		const { stackTraceLimit } = Error;

		Error.stackTraceLimit = 0;

		try {
			return vfs.existsSync(path);
		} finally {
			Error.stackTraceLimit = stackTraceLimit;
		}
	};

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
		if (exists(basePath)) {
			const stats = vfs.statSync(basePath);

			if (stats.isFile()) {
				return basePath;
			}

			// Directory - look for index.js (the editor's: or index.ts)
			for (const index of ["index.js", "index.ts", "index.json"]) {
				const indexPath = pathShim.join(basePath, index);

				if (exists(indexPath)) {
					return indexPath;
				}
			}
		}

		// Try with extensions
		const extensions = [".js", ".ts", ".json", ".node"];

		for (const ext of extensions) {
			const withExt = basePath + ext;

			if (exists(withExt)) {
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

	// Resolve a package's exports field under one set of conditions, what's asked of it by its path in the package, as an
	// npm alias' package.json has another name than the folder it's in
	const tryResolveExports = (pkg: PackageJson, pkgRoot: string, subpath: string, conditions: Parameters<typeof resolveExports>[2]): string | null => {
		try {
			const resolved = resolveExports(pkg, subpath, conditions);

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

		// (but a WebAssembly binding's, as Node's require does: its browser build awaits at its top, which a require can't wait
		// for, as rolldown's loader requires @rolldown/binding-wasm32-wasi)
		if (typeof pkg.browser === "string" && !(Array.isArray(pkg["cpu"]) && pkg["cpu"].includes("wasm32"))) {
			main = pkg.browser;
		}

		// (then main, as Node's require takes it, and only without one the module field an ES-module-only package names, as
		// estree-walker's. Without any, its index, a .js or a .json one, as spdx-license-ids has)
		main ||= pkg.main || pkg.module || "index";

		const mainPath = pathShim.join(pkgRoot, main);

		return tryResolveFile(mainPath);
	};

	// Helper to resolve from a node_modules directory
	// (whether a node_modules is there, found once: a walk up passes one in each folder, most folders have none, and each of
	// the half a dozen paths tried in one that isn't there would miss)
	const hasFolder = (path: string): boolean => {
		if (!foldersCache.has(path)) {
			foldersCache.set(path, exists(path) || null);
		}

		return foldersCache.get(path) === true;
	};

	const resolveInNodeModules = (nodeModulesDir: string, moduleId: string): string | null => {
		if (!hasFolder(nodeModulesDir)) {
			return null;
		}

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
					const resolvedFile = tryResolveExports(pkg, pkgRoot, `.${moduleId.slice(pkgName.length)}`, conditions);

					if (resolvedFile) {
						return resolvedFile;
					}
				}
			}

			// (the package's root, its name alone or with a slash after it, is its browser, main or module entry)
			if (pkgName === moduleId || pkgName + "/" === moduleId) {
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

	// (what a node_modules has of an id, found once: every module below it walks up through it)
	const tryResolveFromNodeModules = (nodeModulesDir: string, moduleId: string): string | null => {
		const key = `${nodeModulesDir}|${moduleId}`;

		if (!nodeModulesCache.has(key)) {
			nodeModulesCache.set(key, resolveInNodeModules(nodeModulesDir, moduleId));
		}

		return nodeModulesCache.get(key);
	};

	// Package imports: #something resolves via nearest package.json "imports" field
	const resolvePackageImport = (id: string, fromDir: string): string => {
		let searchDir = fromDir;

		while (searchDir !== "/") {
			const pkgPath = pathShim.join(searchDir, "package.json");
			const pkg = getParsedPackageJson(pkgPath);

			if (pkg?.["imports"]) {
				try {
					const resolved = resolveImports(pkg, id, { "require": true });

					if (resolved && resolved.length > 0) {
						const fullPath = pathShim.join(searchDir, resolved[0]);

						if (exists(fullPath)) {
							return fullPath;
						}
					}
				} catch {
					// resolveImports throws if no match found
				}
			}

			searchDir = pathShim.dirname(searchDir);
		}

		throw notFound(`Cannot find module '${id}'`);
	};

	// Relative and absolute paths
	const resolvePath = (id: string, fromDir: string, cacheKey: string): string => {
		const resolved = id.startsWith("/")
			? id
			: pathShim.resolve(fromDir, id);

		// Try exact path (one named by its path under a node_modules is installed as one required is, D-39: a run's thread is
		// started on a file of a package the run installed, which the thread hasn't yet)
		if (exists(resolved) || (id.startsWith("/") && installed(resolved) && exists(resolved))) {
			const stats = vfs.statSync(resolved);

			if (stats.isFile()) {
				resolutionCache.set(cacheKey, resolved);

				return resolved;
			}

			// (a folder is its package.json's entry, as Node's require takes one: eslint-plugin-eslint-comments requires the
			// eslint it found loaded so)
			const pkg = getParsedPackageJson(pathShim.join(resolved, "package.json"));
			const main = pkg === null
				? null
				: tryResolveMain(pkg, resolved);

			if (main !== null) {
				resolutionCache.set(cacheKey, main);

				return main;
			}

			// Directory - look for index.js (the editor's: or index.ts)
			for (const index of ["index.js", "index.ts", "index.json"]) {
				const indexPath = pathShim.join(resolved, index);

				if (exists(indexPath)) {
					resolutionCache.set(cacheKey, indexPath);

					return indexPath;
				}
			}
		}

		// Try with extensions
		const extensions = [".js", ".ts", ".json"];

		for (const ext of extensions) {
			const withExt = resolved + ext;

			if (exists(withExt)) {
				resolutionCache.set(cacheKey, withExt);

				return withExt;
			}
		}

		resolutionCache.set(cacheKey, null);
		throw notFound(`Cannot find module '${id}' from '${fromDir}'`);
	};

	// A package's file from a folder, in its node_modules or one above it, up to the root, as Node walks: a folder that's
	// its own parent, as "." is, ends it.
	const resolveUp = (id: string, searchDir: string): string | null => {
		const parent = pathShim.dirname(searchDir);

		return tryResolveFromNodeModules(pathShim.join(searchDir, "node_modules"), id) ?? (parent === searchDir
			? null
			: resolveUp(id, parent));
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
				throw notFound(`Cannot find module '${id}'`);
			}

			return cached;
		}

		// (`.` and `..` are relative too, as Node has them: a folder's index, as `import { pipe } from "."` imports it)
		if (id === "." || id === ".." || id.startsWith("./") || id.startsWith("../") || id.startsWith("/")) {
			return resolvePath(id, fromDir, cacheKey);
		}

		// (the root's node_modules last, which a relative folder's walk doesn't reach)
		const resolved = resolveUp(id, fromDir) ?? tryResolveFromNodeModules("/node_modules", id);

		if (resolved) {
			resolutionCache.set(cacheKey, resolved);

			return resolved;
		}

		// (nothing installed it: the host's to install, then resolved again, its package.json read afresh)
		const parts = id.split("/");
		const name = parts[0].startsWith("@") && parts.length > 1
			? parts[0] + "/" + parts[1]
			: parts[0];

		// (an install only adds files, so what was found stays found, and only what wasn't is looked for again: a run in a
		// fresh workspace installs each package as it first requires it, and ESLint's config would resolve its 3,264 modules
		// again at each of its 248)
		if (!installed && options.install?.(name, fromDir) === true) {
			forgetMisses(resolutionCache, packageJsonCache, nodeModulesCache, foldersCache);

			return resolveModule(id, fromDir, true);
		}

		resolutionCache.set(cacheKey, null);
		throw notFound(`Cannot find module '${id}'`);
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

		// (a data: URL is a module's source itself, as a resolve hook can answer with one)
		const data = resolvedPath.startsWith("data:");
		// (a file whose extension a loader is set for, other than a module's own, is what that loader makes of it)
		const extension = pathShim.extname(resolvedPath);

		if (!data && !OWN_EXTENSIONS.has(extension) && typeof moduleShim._extensions[extension] === "function") {
			(moduleShim._extensions[extension] as Loader)(module, resolvedPath);
			module.loaded = true;

			return module;
		}

    // Handle JSON files
		if (resolvedPath.endsWith(".json")) {
			const content = vfs.readFileSync(resolvedPath, "utf8");

			module.exports = JSON.parse(content);
			module.loaded = true;

			return module;
		}

    // Read and execute JS file
		const rawCode = data
			? dataText(resolvedPath)
			: vfs.readFileSync(resolvedPath, "utf8");
		const dirname = data
			? currentDir
			: pathShim.dirname(resolvedPath);

		// (a program that says another file is what was started, as npx's does of a package's command, hands over to it: it's
		// the entry. The file that was started is the program itself, and imported back it isn't)
		const entry = resolvedPath === process.argv[1] && resolvedPath !== options.argv?.[1];
		const code = compiledFor(resolvedPath, rawCode, options, processedCodeCache, entry);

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
			const linked = linkedIn(code);

			let fn;

			try {
				fn = moduleFunction(code, linked?.awaits === true);
			} catch (evalError) {
				const msg = evalError instanceof Error
					? evalError.message
					: String(evalError);

				throw new SyntaxError(`${msg} (in ${resolvedPath})`, { "cause": evalError });
			}

      // Create dynamic import function for this module context
			const dynamicImport = createDynamicImport(moduleRequire);
			const globals = {
				"fetch": globalThis.fetch,
				"WebSocket": globalThis.WebSocket,
				...options.globalsFor?.(dirname)
			};

			// (its this is its exports, as Node's is)
			const run = () => Reflect.apply(fn, module.exports, [
				module.exports,
				moduleRequire,
				module,
				resolvedPath,
				dirname,
				process,
				consoleWrapper,
				{
					"url": importMetaUrl,
					"dirname": dirname,
					"filename": resolvedPath,
					// (what a specifier names from here, as a URL, as Node's: a package's file, a built-in's node: one)
					"resolve": (specifier: string) => urlOf(moduleRequire.resolve(specifier))
				},
				dynamicImport,
				globals.fetch,
				globals.WebSocket
			]);

			evaluate(module, run, linked, moduleRequire, function() {
				// (one that failed loads again as it's next imported, as a module that throws as it loads does)
				if (moduleCache[resolvedPath] === module) {
					delete moduleCache[resolvedPath];
				}
			});

			// WORKAROUND: ajv 6 nests each check in the one before it unless it's to report every error, and a schema of
			// many properties then nests deeper than V8 can compile: @eslint/css's use-baseline, of 580, throws "Maximum call
			// stack size exceeded" in a Chromium 159 worker as ESLint checks a config. So it reports every error here.
			if (resolvedPath.endsWith("/node_modules/ajv/lib/ajv.js")) {
				module.exports = everyError(module.exports as object);
			}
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

	const unhooked = (id: string): unknown => {
		if (options.modules?.[id] !== undefined) {
			return unhooked(options.modules[id]);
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

		// (Node's legacy constants: os's, fs's and crypto's together)
		if (id === "constants") {
			return {
				...osShim.constants.errno,
				...osShim.constants.priority,
				...osShim.constants.signals,
				...fsShim.constants,
				...cryptoShim.constants
			};
		}

		if (id === "process") {
			return process;
		}

    // Special handling for 'module' - provide a working createRequire
		if (id === "module") {
			return {
				...moduleShim,
				"registerHooks": function({ resolve, load }: { "resolve"?: ResolveHook; "load"?: unknown }) {
					if (load !== undefined) {
						throw new Error("Not yet implemented.");
					}

					const hooks = hooksOf(moduleCache);

					hooks.push(resolve);

					return {
						"deregister": function() {
							hooks.splice(hooks.indexOf(resolve), 1);
						}
					};
				},
				"createRequire": (given: string | URL) => {
					// (a URL as its href, as Node takes one, and a file: URL's path, however many slashes it's written with:
					// tsup's shim writes `file:${__filename}`, which a URL parser may give as file://node_modules/…)
					const filenameOrUrl = String(given);
					const fromPath = filenameOrUrl.startsWith("file:")
						? pathOfFileUrl(filenameOrUrl)
						: filenameOrUrl;

          // Get directory from the path
					const fromDir = pathShim.dirname(fromPath);
          // Return a require function that resolves from this directory
					const newRequire = createRequire(
						vfs,
						fsShim,
						process,
						fromDir,
						moduleCache,
						options,
						processedCodeCache
					);

					newRequire.cache = moduleCache;

					return newRequire;
				}
			};
		}

		if (builtinModules[id]) {
			return builtinModules[id];
		}

		const resolved = resolveModule(pathOf(id), currentDir);

		// If resolved to a built-in name (shouldn't happen but safety check)
		if (builtinModules[resolved]) {
			return builtinModules[resolved];
		}

		return loadModule(resolved).exports;
	};

	// What a specifier names, as a URL, by the program's resolve hooks, each handed the one before it, the first the
	// runtime's own resolution: the last registered runs first, as Node's does.
	const hooked = (id: string): string => {
		const context = { "parentURL": `file://${currentDir}/` };
		const own = (specifier: string): { "url": string } => {
			const resolved = resolveModule(pathOf(options.modules?.[specifier] ?? specifier), currentDir);

			if (resolved.startsWith("/")) {
				return { "url": `file://${resolved}` };
			}

			return { "url": `node:${resolved}` };
		};

		type Next = (specifier: string, given?: { "parentURL"?: string }) => { "url": string };

		const chained = hooksOf(moduleCache).reduce<Next>((next, hook) => (specifier, given) => hook(specifier, given ?? context, next), own);

		return chained(id, context).url;
	};

	const required = (id: string): unknown => {
		if (hooksOf(moduleCache).length === 0) {
			return unhooked(id);
		}

		const url = hooked(id);

		return url.startsWith("data:")
			? loadModule(url).exports
			: unhooked(url);
	};

	const require: RequireFunction = (id: string): unknown => {
		const loaded = required(id);

		return options.required?.(id.replace(/^node:/u, ""), currentDir, loaded) ?? loaded;
	};

	require.resolve = (id: string): string => {
		if (hooksOf(moduleCache).length > 0) {
			const url = hooked(id);

			if (url.startsWith("data:")) {
				return url;
			}

			id = url;
		}

		if (id === "fs" || id === "process" || builtinModules[id]) {
			return id;
		}

		return resolveModule(pathOf(id), currentDir);
	};

	require.cache = moduleCache;
	require.extensions = moduleShim._extensions;

	return require;
}

// (the host's own, as a module finds the run's at globalThis.console, as Vite's logger looks for it)
const hostConsole = console;

/**
 * Create a console wrapper that can capture output
 */
function createConsoleWrapper(
	onConsole?: (method: string, args: unknown[]) => void
): Console {
	const wrapper = {
		"log": (...args: unknown[]) => {
			hostConsole.log(...args);
			onConsole?.("log", args);
		},
		"error": (...args: unknown[]) => {
			hostConsole.error(...args);
			onConsole?.("error", args);
		},
		"warn": (...args: unknown[]) => {
			hostConsole.warn(...args);
			onConsole?.("warn", args);
		},
		"info": (...args: unknown[]) => {
			hostConsole.info(...args);
			onConsole?.("info", args);
		},
		"debug": (...args: unknown[]) => {
			hostConsole.debug(...args);
			onConsole?.("debug", args);
		},
		"trace": (...args: unknown[]) => {
			hostConsole.trace(...args);
			onConsole?.("trace", args);
		},
		"dir": (obj: unknown) => {
			hostConsole.dir(obj);
			onConsole?.("dir", [obj]);
		},
		"time": hostConsole.time.bind(hostConsole),
		"timeEnd": hostConsole.timeEnd.bind(hostConsole),
		"timeLog": hostConsole.timeLog.bind(hostConsole),
		"assert": hostConsole.assert.bind(hostConsole),
		"clear": hostConsole.clear.bind(hostConsole),
		"count": hostConsole.count.bind(hostConsole),
		"countReset": hostConsole.countReset.bind(hostConsole),
		"group": hostConsole.group.bind(hostConsole),
		"groupCollapsed": hostConsole.groupCollapsed.bind(hostConsole),
		"groupEnd": hostConsole.groupEnd.bind(hostConsole),
		"table": hostConsole.table.bind(hostConsole)
	};

	return wrapper as unknown as Console;
}

// A function's source says what its file does, not the wrapper's names for import.meta and import(): Vite writes what
// preloads a page's chunks from its own function's source.
function setupFunctionSource(): void {
	const { "toString": sourceOf } = Function.prototype;

	if (Object.hasOwn(sourceOf, "__patched")) {
		return;
	}

	// eslint-disable-next-line no-extend-native -- It gives back what V8's does for the file's own source.
	Function.prototype.toString = Object.assign(function(this: unknown) {
		return (sourceOf.call(this) as string).replace(/\b__importMeta\b/gu, "import.meta").replace(/\b__dynamicImport\b/gu, "import");
	}, { "__patched": true });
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

// The timers set and still to fire that haven't been unref'd, which Node's process lasts on, and what waits for the last.
const refed = new Set<object>();
let drained: PromiseWithResolvers<void> | undefined;

function unrefed(timer: object): void {
	refed.delete(timer);

	if (refed.size === 0) {
		drained?.resolve();
		drained = undefined;
	}
}

// Node's setImmediate where there's none, as in a browser: a message posted to itself, which runs on the host's next turn,
// where a setTimeout of 0 is held back 4 ms once nested. It runs its ticks as it returns, as Node's does, and keeps the
// process going until it runs or is cleared.
const immediates = new Map<number, { "handle": object; "run": () => void }>();
let posted: MessagePort | undefined;
let immediated = 0;

function immediate(callback: (...values: unknown[]) => void, ...values: unknown[]) {
	immediated += 1;

	const id = immediated;
	const handle = {
		"ref": function() {
			if (immediates.has(id)) {
				refed.add(handle);
			}

			return handle;
		},
		"unref": function() {
			unrefed(handle);

			return handle;
		},
		"hasRef": () => refed.has(handle),
		[Symbol.toPrimitive]: () => id
	};

	immediates.set(id, {
		"handle": handle,
		"run": function() {
			unrefed(handle);
			Reflect.apply(callback, undefined, values);
			runTicks();
		}
	});
	refed.add(handle);

	if (posted === undefined) {
		const channel = new MessageChannel();

		channel.port1.onmessage = function({ data }) {
			const each = immediates.get(data);

			immediates.delete(data);
			each?.run();
		};

		// (Node's port keeps its process going while it listens: the immediates waiting do instead)
		(channel.port1 as unknown as { "unref"?: () => void }).unref?.();
		posted = channel.port2;
	}

	posted.postMessage(id);

	return handle;
}

function clearImmediate(handle: unknown): void {
	const each = immediates.get(Number(handle));

	if (each !== undefined) {
		immediates.delete(Number(handle));
		unrefed(each.handle);
	}
}

function setupImmediatePolyfill(): void {
	if (typeof globalThis.setImmediate === "undefined") {
		pageGlobals["setImmediate"] = immediate;
		pageGlobals["clearImmediate"] = clearImmediate;
	}
}

// What settles once no timer keeps the process going, or undefined if none does now.
export function timersSet(): Promise<void> | undefined {
	if (refed.size === 0) {
		return undefined;
	}

	drained ??= Promise.withResolvers<void>();

	return drained.promise;
}

// setTimeout and setInterval give Node's Timeout objects, with ref, unref, refresh and hasRef, where a browser gives a
// number: many packages call unref. One set and not unref'd keeps the process going until it fires or is cleared.
function setupTimerPolyfill(): void {
	if ((globalThis.setTimeout as unknown as Record<string, unknown>)["__patched"]) {
		return;
	}

	const origSetTimeout = globalThis.setTimeout.bind(globalThis);
	const origSetInterval = globalThis.setInterval.bind(globalThis);
	const origClearTimeout = globalThis.clearTimeout.bind(globalThis);
	const origClearInterval = globalThis.clearInterval.bind(globalThis);
	// (by number, a timer still to fire, so clearing one by its number ends it too: a browser's id is one, and Node's
	// Timeout gives one)
	const live = new Map<unknown, object>();
	const numberOf = (id: unknown) => (typeof id === "object" && id !== null
		? Number(id)
		: id);
	// (the timer this one is set on, where it's a Timeout too, as Node's and tsval's are, so one unref'd doesn't keep the
	// host going either)
	const underneath = (id: unknown) => (typeof id === "object" && id !== null
		? id as { "ref"?: () => unknown; "unref"?: () => unknown }
		: undefined);
	const timerOf = (set: (callback: (...values: unknown[]) => void, delay?: number, ...values: unknown[]) => unknown, repeats: boolean) => Object.assign(function(callback: (...values: unknown[]) => void, delay?: number, ...values: unknown[]) {
		const timer = {
			"_id": undefined as unknown,
			"ref": function() {
				if (live.has(numberOf(timer._id))) {
					refed.add(timer);
				}

				underneath(timer._id)?.ref?.();

				return timer;
			},
			"unref": function() {
				unrefed(timer);
				underneath(timer._id)?.unref?.();

				return timer;
			},
			"hasRef": () => refed.has(timer),
			"refresh": function() {
				return timer;
			},
			[Symbol.toPrimitive]: function() {
				return numberOf(timer._id);
			}
		};

		timer._id = set(function(...args: unknown[]) {
			if (!repeats) {
				live.delete(numberOf(timer._id));
				unrefed(timer);
			}

			Reflect.apply(callback, undefined, args);
			runTicks();
		}, delay, ...values);
		live.set(numberOf(timer._id), timer);
		refed.add(timer);

		return timer;
	}, { "__patched": true });

	const timerId = (timer: unknown) => (timer as Record<string, unknown> | null | undefined)?.["_id"] ?? timer;
	const cleared = (timer: unknown) => {
		const id = numberOf(timerId(timer));
		const each = live.get(id);

		live.delete(id);

		if (each !== undefined) {
			unrefed(each);
		}

		return id;
	};

	pageGlobals["setTimeout"] = timerOf(origSetTimeout, false);
	pageGlobals["setInterval"] = timerOf(origSetInterval, true);
	pageGlobals["clearTimeout"] = (timer: unknown) => {
		origClearTimeout(cleared(timer) as Parameters<typeof origClearTimeout>[0]);
	};

	pageGlobals["clearInterval"] = (timer: unknown) => {
		origClearInterval(cleared(timer) as Parameters<typeof origClearInterval>[0]);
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
 */
export class Runtime {
	private readonly fsShim: FsShim;
	private readonly process: Process;
	private readonly moduleCache: Record<string, Module> = {};
	private readonly options: RuntimeOptions;
	/** Cache for pre-processed code (after ESM transform) before eval */
	private readonly processedCodeCache: Compiled;

	// The editor's: the runtime reads the disk through node:fs, with all of Node's API and raw bytes, as a program's own
	// fs does. In the editor, node:fs is the workspace's ZenFS.
	public constructor(options: RuntimeOptions = {}) {
		this.processedCodeCache = options.compiled ?? new Map<string, string>();
		// Create process first so we can get cwd for fs shim
		this.process = createProcess({
			"cwd": options.cwd || "/",
			"env": options.env,
			"argv": options.argv,
			"onStdout": options.onStdout,
			"onStderr": options.onStderr,
			"onExit": options.onExit
		});
		// Create fs shim with cwd getter for relative path resolution
		// (on the disk, a package the program looks for under a node_modules is installed as one required is, D-39)
		this.fsShim = createFsShim(installingDisk(disk), () => this.process.cwd());

		// The editor's: what the shim lacks of Node's fs is the disk's own, as fs.promises.mkdtemp.
		// WARN: a relative path given one of those is the disk's, not the program's cwd: ZenFS's is `/`.
		fillIn(this.fsShim, disk);
		fillIn(this.fsShim.promises, disk.promises);

		this.options = options;

		// (a package a program or a WebAssembly module looks for by its path is installed as one required is)
		if (options.install !== undefined) {
			setInstall(options.install);
		}

		// The editor's: process.getBuiltinModule (Node 22.3), a built-in by its name as require gives it, and undefined for
		// anything else. util's isEntry reads node:fs through it.
		this.process.getBuiltinModule = (id: string): unknown => {
			const name = id.replace(/^node:/u, "");

			return isBuiltin(name)
				? this.requireFrom(this.process.cwd() + "/")(name)
				: undefined;
		};

		setupImmediatePolyfill();
		setupTimerPolyfill();

		// Polyfill Error.captureStackTrace/prepareStackTrace for Safari/WebKit
		// (V8-specific API used by Express's depd and other npm packages)
		setupStackTracePolyfill();

		// Polyfill TextDecoder to handle base64/base64url/hex gracefully
		// (Some CLI tools incorrectly try to use TextDecoder for these)
		setupTextDecoderPolyfill();

		setupFunctionSource();
	}

  // The editor's: what `require` gives the file at `from`, as tsval asks for a program's package imports. Given
	// `modules`, it loads each module into those, apart from the program's, as workerd gives a Worker modules of its own.
	public requireFrom(from: string, modules: Record<string, Module> = this.moduleCache): RequireFunction {
		const require = createRequire(
			disk,
			this.fsShim,
			this.process,
			pathShim.dirname(from),
			modules,
			this.options,
			this.processedCodeCache
		);

		require.cache = modules;

		return require;
	}

  /**
   * Get the process object
   */
	public getProcess(): Process {
		return this.process;
	}
}

// Re-export types
export type { IRuntimeOptions } from "./runtime-interface";

export type { Spawned } from "./shims/child_process";
export { setSpawner } from "./shims/child_process";
export type { Send } from "./shims/http";
export { clientWith, loopback, loopbackWebSocket, sendRequest, setServerCloseCallback, setServerListenCallback } from "./shims/http";
export { runTicks } from "./shims/process";
export type { Said, Thread, ThreadOptions } from "./shims/worker_threads";
export { becomeThread, MessagePort, setThreads } from "./shims/worker_threads";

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

		// A file of the folder's, loaded as Run File loads a program's packages.
		const load = (name: string, argv?: string[]) => new Runtime({
			"cwd": folder,
			"argv": argv
		}).requireFrom(`${folder}/${name}`)(`${folder}/${name}`);

		// A package reads the disk's bytes as they are, and can delete what it wrote.
		assert.deepEqual(load("package.js"), {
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

		const program = new Runtime({
			"cwd": folder,
			"argv": ["node", `${folder}/program.js`]
		}).requireFrom(`${folder}/program.js`);

		const said = program("said") as { "word": string; "twice": string };

		assert.deepEqual([said.word, said.twice], ["said", "said said"]);

		// But a package's command, started as npx starts one, by a program that says the command's file is what was
		// started, is the entry: what it does is its isEntry block, as util-lint's is. Imported by another, it isn't.
		disk.writeFileSync(`${folder}/node_modules/said/command.js`, [
			"import { isEntry } from \"./entry.js\";",
			"export const did = [];",
			"if (isEntry(import.meta)) { did.push(await Promise.resolve(\"ran\")); }"
		].join("\n"));
		disk.writeFileSync(`${folder}/node_modules/said/entry.js`, "export const isEntry = (meta) => meta.url === \"file://\" + process.argv[1];");
		disk.writeFileSync(`${folder}/npx.cjs`, `process.argv[1] = ${JSON.stringify(`${folder}/node_modules/said/command.js`)};\nmodule.exports = import(process.argv[1]);`);
		assert.deepEqual((await (load("npx.cjs", ["node", `${folder}/npx.cjs`]) as Promise<{ "did": string[] }>)).did, ["ran"]);
		assert.deepEqual((program("said/command.js") as { "did": string[] }).did, []);

		// One whose isEntry block awaits, as util's env does, doesn't await at its top level, so what imports it is all
		// there as a require returns it, as backlog's command line takes juvy.
		disk.writeFileSync(`${folder}/node_modules/said/tested.mjs`, [
			"export const word = \"tested\";",
			"function isEntry() { return true; }",
			"if (isEntry(import.meta)) { await Promise.resolve(); }"
		].join("\n"));
		disk.writeFileSync(`${folder}/node_modules/said/importer.mjs`, [
			"import { word } from \"./tested.mjs\";",
			"export const heard = word;"
		].join("\n"));
		assert.equal((program("said/importer.mjs") as { "heard": string }).heard, "tested");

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

		// A package the program has is the one it gets, not something standing in for it.
		disk.mkdirSync(`${folder}/node_modules/prettier`);
		disk.writeFileSync(`${folder}/node_modules/prettier/package.json`, JSON.stringify({ "name": "prettier", "main": "index.js" }));
		disk.writeFileSync(`${folder}/node_modules/prettier/index.js`, "module.exports = { \"own\": true };");
		assert.equal((program("prettier") as { "own"?: boolean }).own, true);

		// A package with an ES module build beside its main is required as its main, as Node's require does: lucide's main
		// is one file, and its module imports a file for each of its 2,100 icons.
		disk.mkdirSync(`${folder}/node_modules/built`);
		disk.writeFileSync(`${folder}/node_modules/built/package.json`, JSON.stringify({ "name": "built", "main": "main.js", "module": "module.mjs" }));
		disk.writeFileSync(`${folder}/node_modules/built/main.js`, "module.exports = { \"from\": \"main\" };");
		disk.writeFileSync(`${folder}/node_modules/built/module.mjs`, "export const from = \"module\";");
		assert.equal((program("built") as { "from": string }).from, "main");

		// A file of an extension a loader is set for in require.extensions is what the loader makes of it, as Node's is: the
		// editor's wrangler requires a Worker's .html and .txt as their text.
		disk.writeFileSync(`${folder}/node_modules/built/code.txt`, "Your code is ABCD-2345.");
		program.extensions[".txt"] = function(module: Module, filename: string) {
			module.exports = disk.readFileSync(filename, "utf8");
		};

		assert.equal(program("built/code.txt"), "Your code is ABCD-2345.");

		// A module's this is its exports, as Node's is, not the global object: tslib 1 puts its helpers on the global object,
		// and a package compiled with TypeScript's own takes this's first.
		disk.writeFileSync(`${folder}/node_modules/built/self.js`, "module.exports.self = this === module.exports;");
		assert.equal((program("built/self.js") as { "self": boolean }).self, true);

		// A file: URL names its file, and a resolve hook registered with node:module's registerHooks answers first, as Node's
		// do: the API's log.test.ts stands in for cloudflare:workers with a data: URL so.
		assert.equal((program(`file://${folder}/node_modules/built/self.js`) as { "self": boolean }).self, true);

		const { deregister } = (program("node:module") as { "registerHooks": (hooks: { "resolve": ResolveHook }) => { "deregister": () => void } }).registerHooks({
			"resolve": (specifier, context, next) => (specifier === "cloudflare:workers"
				? { "url": "data:text/javascript,export const tracing = %22stood in%22;", "shortCircuit": true }
				: next(specifier, context))
		});

		assert.equal((program("cloudflare:workers") as { "tracing": string }).tracing, "stood in");
		assert.equal((program("built") as { "from": string }).from, "main");
		deregister();

		// Required into modules of its own, a package is loaded apart from the program's, as the editor's wrangler loads a
		// Worker.
		const apart = new Runtime({ "cwd": folder }).requireFrom(`${folder}/program.js`, {});

		assert.notEqual(apart("said"), program("said"));
		assert.equal(program("said"), program("said"));

		// A package's AsyncLocalStorage keeps its store across its awaits, as just-bash keeps each command's (D-23): a
		// CommonJS one's async functions, its class fields defined as the language defines them, after a super() its
		// minified constructor calls in a comma chain, or one it calls in each branch of an if.
		disk.mkdirSync(`${folder}/node_modules/stored`);
		disk.writeFileSync(`${folder}/node_modules/stored/package.json`, JSON.stringify({ "name": "stored", "main": "index.js" }));
		disk.writeFileSync(`${folder}/node_modules/stored/index.js`, [
			"const { AsyncLocalStorage } = require(\"node:async_hooks\");",
			"const storage = new AsyncLocalStorage();",
			"class Base { constructor(name) { this.named = name; } }",
			"class Command extends Base { name = \"cd\"; constructor() { super(\"cd\"), this.kind = \"builtin\"; } }",
			"class Alias extends Base { kind = \"alias\"; constructor(of) { if (of === undefined) { super(\"none\"); } else super(of); this.of = this.kind; } }",
			"async function inner() {",
			"\tawait null;",
			"\tawait new Promise((resolve) => setTimeout(resolve, 1));",
			"\treturn storage.getStore();",
			"}",
			"module.exports = async () => [await storage.run(\"kept\", async () => [await inner(), { ...new Command() }, { ...new Alias() }, { ...new Alias(\"cd\") }]), storage.getStore()];"
		].join("\n"));
		assert.deepEqual(await (program("stored") as () => Promise<unknown>)(), [
			[
				"kept",
				{ "named": "cd", "name": "cd", "kind": "builtin" },
				{ "named": "none", "kind": "alias", "of": "alias" },
				{ "named": "cd", "kind": "alias", "of": "alias" }
			],
			undefined
		]);

		// A package's async generators, compiled down with its awaits, still read %AsyncIteratorPrototype% off one, as Node's
		// streams do (@zenfs/streams' readable.js), and still iterate.
		disk.mkdirSync(`${folder}/node_modules/iterating`);
		disk.writeFileSync(`${folder}/node_modules/iterating/package.json`, JSON.stringify({ "name": "iterating", "main": "index.js" }));
		disk.writeFileSync(`${folder}/node_modules/iterating/index.js`, [
			"const AsyncIteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf(async function* () { }).prototype);",
			"async function* counted() { yield 1; await null; yield 2; }",
			"module.exports = async () => { const seen = []; for await (const each of counted()) { seen.push(each); } return [typeof AsyncIteratorPrototype[Symbol.asyncIterator], seen]; };"
		].join("\n"));
		assert.deepEqual(await (program("iterating") as () => Promise<unknown>)(), [
			"function",
			[1, 2]
		]);

		// A package installed under another name, as an npm alias is, gives what its exports say.
		disk.mkdirSync(`${folder}/node_modules/renamed`);
		disk.writeFileSync(`${folder}/node_modules/renamed/package.json`, JSON.stringify({
			"name": "original",
			"main": "main.js",
			"exports": {
				".": { "require": "./exported.js" },
				"./part": "./inside.js"
			}
		}));

		for (const name of ["main", "exported", "inside"]) {
			disk.writeFileSync(`${folder}/node_modules/renamed/${name}.js`, `module.exports = "${name}";`);
		}

		assert.equal(program("renamed"), "exported");
		assert.equal(program("renamed/part"), "inside");

		// One exported as default with no name is an async generator function too, as node:test takes a reporter's.
		disk.writeFileSync(`${folder}/reporter.mjs`, "export default async function* (source) { for await (const each of source) { yield each * 2; } }");

		const reporter = (load("reporter.mjs") as { "default": (source: number[]) => AsyncGenerator<number> }).default;

		assert.equal(reporter.constructor.name, "AsyncGeneratorFunction");
		assert.deepEqual(await Array.fromAsync(reporter([1, 2])), [2, 4]);

		// A function's source is as its file has it, as Vite writes a page's preloader from its own, and globalThis.console
		// is the run's, as Vite's logger takes it.
		disk.writeFileSync(`${folder}/sourced.mjs`, [
			"export const source = (function() { return [import.meta.url, () => import(\"./served.js\")]; }).toString();",
			"export const same = globalThis.console === console;"
		].join("\n"));

		const sourced = load("sourced.mjs") as { "source": string; "same": boolean };

		assert.match(sourced.source, /import\.meta\.url.*import\("\.\/served\.js"\)/su);
		assert.equal(sourced.same, true);

		// Node's legacy and subpath built-ins, as graceful-fs in playwright-core requires constants and stream/promises, and
		// net its defaults, and miniflare dns/promises and stream/web, and a server closes its connections, as debug-mcp's
		// tests close theirs, and buffer tells UTF-8 from what isn't, as ws checks a long text frame.
		disk.writeFileSync(`${folder}/built-ins.js`, [
			"const { SIGTERM, F_OK } = require(\"constants\");",
			"const server = require(\"http\").createServer();",
			"server.closeAllConnections();",
			"server.closeIdleConnections();",
			"const net = require(\"net\");",
			"module.exports = [SIGTERM, F_OK, typeof require(\"node:dns/promises\").lookup, require(\"stream/web\").ReadableStream === ReadableStream, net.getDefaultAutoSelectFamily(), net.getDefaultAutoSelectFamilyAttemptTimeout(), require(\"buffer\").isUtf8(Buffer.from(\"héllo\")), require(\"buffer\").isUtf8(Buffer.from([0xC3, 0x28]))];"
		].join("\n"));
		assert.deepEqual(load("built-ins.js"), [
			15,
			0,
			"function",
			true,
			true,
			250,
			true,
			false
		]);

		// A fetch to localhost on a port a package's server listens on is answered by that server, as Node's loopback
		// reaches it, as debug-mcp's tests fetch the MCP server they start; another goes on to the fetch it's given.
		disk.writeFileSync(`${folder}/served.js`, [
			"const server = require(\"http\").createServer(function(request, response) {",
			"\tlet body = \"\";",
			"\trequest.on(\"data\", (chunk) => { body += chunk; });",
			"\trequest.on(\"end\", () => { response.writeHead(201, { \"x-served\": \"yes\" }).appendHeader(\"x-served\", \"again\"); response.end(request.method + \" \" + request.url + \" \" + body); });",
			"});",
			"module.exports = new Promise((resolve) => { server.listen(39617, () => resolve(server)); });"
		].join("\n"));

		const served = await (load("served.js") as Promise<{ "close": () => void }>);

		try {
			const answer = await httpShim.loopback(async () => Promise.resolve(new Response("elsewhere")))("http://localhost:39617/tools?list", {
				"method": "POST",
				"body": "{}"
			});

			assert.deepEqual([
				answer.status,
				answer.headers.get("x-served"),
				await answer.text()
			], [201, "yes, again", "POST /tools?list {}"]);
			assert.equal(await (await httpShim.loopback(async () => Promise.resolve(new Response("elsewhere")))("http://localhost:39618/")).text(), "elsewhere");
		} finally {
			served.close();
		}

		// A WebSocket to localhost on a port a package's server listens on reaches that server's upgrade, as debug-mcp's
		// tests link stand-in tabs to the ws server they start, and closes cleanly. Its events are tasks, as a socket's I/O is,
		// so a port's message sent first is heard first, as those tests link hubs over a MessageChannel while they connect.
		disk.cpSync(path.dirname((await import("node:module")).createRequire(import.meta.url).resolve("ws/package.json")), `${folder}/node_modules/ws`, { "recursive": true });
		disk.writeFileSync(`${folder}/echo.js`, [
			"const { WebSocketServer } = require(\"ws\");",
			"const server = require(\"http\").createServer();",
			"new WebSocketServer({ \"server\": server }).on(\"connection\", (socket) => { socket.on(\"message\", (data) => { socket.send(\"echo \" + data); }); });",
			"module.exports = new Promise((resolve) => { server.listen(39619, () => resolve(server)); });"
		].join("\n"));

		const echoing = await (load("echo.js") as Promise<{ "close": () => void }>);
		const ports = new MessageChannel();

		try {
			const heard: string[] = [];

			ports.port2.addEventListener("message", function() {
				heard.push("port");
			});
			ports.port2.start();
			ports.port1.postMessage("linked");

			const socket = new (httpShim.loopbackWebSocket(WebSocket))("ws://localhost:39619/");
			const said = await new Promise(function(resolve, reject) {
				socket.addEventListener("open", function() {
					heard.push("open");
					socket.send("hello");
				});
				socket.addEventListener("message", function(event) {
					resolve(event.data);
				});
				socket.addEventListener("error", reject);
			});
			const closed = new Promise(function(resolve) {
				socket.addEventListener("close", function(event) {
					resolve([event.code, event.wasClean]);
				});
			});

			socket.close(1000);
			assert.deepEqual([said, await closed, heard], [
				"echo hello",
				[1000, true],
				["port", "open"]
			]);
		} finally {
			ports.port1.close();
			echoing.close();
		}

		// A name with a slash after it is the package's folder, through its main, as npm's assert requires `util/` for the
		// package rather than the built-in.
		disk.mkdirSync(`${folder}/node_modules/util`);
		disk.writeFileSync(`${folder}/node_modules/util/package.json`, JSON.stringify({ "name": "util", "main": "util.js" }));
		disk.writeFileSync(`${folder}/node_modules/util/util.js`, "module.exports = { \"own\": true };");
		assert.deepEqual([(program("util/") as { "own"?: boolean }).own, (program("util") as { "own"?: boolean }).own], [true, undefined]);

		// So is a package's folder by its path, as eslint-plugin-eslint-comments requires the eslint it found loaded.
		assert.equal((program(`${folder}/node_modules/util/`) as { "own"?: boolean }).own, true);

		// An ES module may make a require of its own, as @humanwhocodes/module-importer does, and its imports still load.
		disk.writeFileSync(`${folder}/own-require.mjs`, [
			"import { createRequire } from \"node:module\";",
			"",
			"const require = createRequire(import.meta.url);",
			"",
			"export const own = require(\"./node_modules/util/util.js\").own;"
		].join("\n"));
		assert.equal((program(`${folder}/own-require.mjs`) as { "own"?: boolean }).own, true);

		// A file beside a module is read by a URL made from `file:${__filename}` as Chrome gives it, its first folder the
		// host, as lightningcss-wasm reads its WebAssembly.
		disk.writeFileSync(`${folder}/beside.js`, "module.exports = require(\"fs\").readFileSync(new URL(\"beside.txt\", \"file:/\" + __filename), \"utf8\");");
		disk.writeFileSync(`${folder}/beside.txt`, "beside");
		assert.equal(load("beside.js"), "beside");

		// A CommonJS module may make a require from its file: URL as tsup's shim writes it, `file:${__filename}`, as
		// eslint-plugin-unused-imports does, and the packages it requires are found. One made from a relative path ends
		// its walk at ".", and what it can't find is an error, not a walk that never ends.
		disk.mkdirSync(`${folder}/node_modules/tsup-made`, { "recursive": true });
		disk.writeFileSync(`${folder}/node_modules/tsup-made/package.json`, JSON.stringify({ "name": "tsup-made", "main": "index.js" }));
		disk.writeFileSync(`${folder}/node_modules/tsup-made/index.js`, "exports.own = true;");
		disk.writeFileSync(`${folder}/tsup-require.js`, [
			"const { createRequire } = require(\"node:module\");",
			"",
			`exports.own = createRequire(\`file:\${__filename}\`)("tsup-made").own && createRequire(new URL(\`file://\${__filename}\`))("tsup-made").own;`,
			"",
			"try {",
			"\tcreateRequire(\"relative/made.js\")(\"nothing-has-this\");",
			"} catch (error) {",
			"\texports.missing = error.message;",
			"\texports.code = error.code;",
			"}"
		].join("\n"));

		const tsupMade = program(`${folder}/tsup-require.js`) as { "own"?: boolean; "missing"?: string; "code"?: string };

		assert.equal(tsupMade.own, true);
		assert.match(tsupMade.missing, /Cannot find module 'nothing-has-this'/u);
		assert.equal(tsupMade.code, "MODULE_NOT_FOUND");

		// What such a require loads is kept with the code made ready to run, as what the program requires is, so a run
		// after this one doesn't make it again: ESLint's plugins load 512 modules so.
		const compiled = new Map<string, string>();

		const caching = new Runtime({ "cwd": folder, "compiled": compiled });

		caching.requireFrom(`${folder}/program.js`)(`${folder}/tsup-require.js`);
		const kept = Array.from(compiled.keys()).some((key) => key.startsWith(`${folder}/node_modules/tsup-made/index.js|`));

		assert.equal(kept, true);

		// An ES module may await at its top level, as util's ESLint preset does, and a module that imports it runs once
		// it has settled, as ESLint's import() of a config that imports the preset does.
		disk.writeFileSync(`${folder}/preset.mjs`, "export default await new Promise((resolve) => setTimeout(() => resolve([\"preset\"]), 10));\n");
		disk.writeFileSync(`${folder}/settled.config.mjs`, "import preset from \"./preset.mjs\";\n\nexport default [...preset, \"own\"];\n");
		disk.writeFileSync(`${folder}/imports-config.js`, "module.exports = (async () => (await import(\"./settled.config.mjs\")).default)();\n");
		assert.deepEqual(await (program(`${folder}/imports-config.js`) as Promise<string[]>), ["preset", "own"]);

		// import() of a module that exports a function names what's set on it, as Node's does: jiti's createJiti, which
		// ESLint imports to load a TypeScript config.
		disk.writeFileSync(`${folder}/made.js`, "function make() {}\n\nmodule.exports = make;\nmodule.exports.createMade = make;\n");
		disk.writeFileSync(`${folder}/imports-made.js`, "module.exports = (async () => typeof (await import(\"./made.js\")).createMade)();\n");
		assert.equal(await (program(`${folder}/imports-made.js`) as Promise<string>), "function");
		// A .cjs file's import() is the runtime's too, as jiti's lib/jiti.cjs imports node:fs for a TypeScript config.
		disk.writeFileSync(`${folder}/imports-made.cjs`, "module.exports = import(\"./made.js\").then((made) => typeof made.createMade);\n");
		assert.equal(await (program(`${folder}/imports-made.cjs`) as Promise<string>), "function");

		// A recursive readdir lists what's in the folders below too, whichever way it's asked, as the editor's ESLint config
		// reads Web Awesome's stylesheets for the classes they declare.
		disk.mkdirSync(`${folder}/styles/utilities`, { "recursive": true });
		disk.writeFileSync(`${folder}/styles/utilities/gap.css`, ".wa-gap-xs {}\n");
		disk.writeFileSync(`${folder}/lists.js`, [
			"const fs = require(\"fs\");",
			"const asked = [__dirname + \"/styles\", { recursive: true }];",
			"module.exports = Promise.all([fs.readdirSync(...asked), fs.promises.readdir(...asked), new Promise((resolve, reject) => fs.readdir(...asked, (error, names) => error ? reject(error) : resolve(names)))]);"
		].join("\n"));
		assert.deepEqual(await (program(`${folder}/lists.js`) as Promise<string[][]>), Array.from({ "length": 3 }, () => ["utilities", "utilities/gap.css"]));

		// ajv 6 compiles a schema of 1,000 properties, as it must @eslint/css's use-baseline's 580 for ESLint to check a
		// config in a browser's worker. (ESLint's ajv, with what it requires.)
		const { createRequire } = await import("node:module");

		function copyPackage(from: string, name: string) {
			const manifest = createRequire(from).resolve(`${name}/package.json`);

			if (!disk.existsSync(`${folder}/node_modules/${name}`)) {
				disk.cpSync(path.dirname(manifest), `${folder}/node_modules/${name}`, { "recursive": true });

				for (const dependency of Object.keys((JSON.parse(disk.readFileSync(manifest, "utf8")) as { "dependencies"?: object }).dependencies ?? {})) {
					copyPackage(manifest, dependency);
				}
			}
		}

		copyPackage(createRequire(import.meta.url).resolve("eslint/package.json"), "ajv");
		disk.writeFileSync(`${folder}/many.js`, [
			"const Ajv = require(\"ajv\");",
			"const properties = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [\"p\" + index, { type: \"string\" }]));",
			"const validate = new Ajv().compile({ type: \"object\", properties });",
			"module.exports = [validate({ p1: \"a\" }), validate({ p1: 1 })];"
		].join("\n"));
		assert.deepEqual(program(`${folder}/many.js`), [true, false]);

		// jiti runs a TypeScript module, as ESLint loads a TypeScript config through it without its
		// unstable_native_nodejs_ts_config flag.
		copyPackage(import.meta.url, "jiti");
		disk.writeFileSync(`${folder}/tiny.ts`, "const one: number = 1;\n\nexport default { one };\n");
		disk.writeFileSync(`${folder}/jitis.js`, "module.exports = require(\"jiti\").createJiti(__filename).import(\"./tiny.ts\", { default: true });\n");
		assert.deepEqual(await (program(`${folder}/jitis.js`) as Promise<object>), { "one": 1 });

		// A package with no main is its index, a JSON one too, as spdx-license-ids is.
		disk.mkdirSync(`${folder}/node_modules/ids-only`, { "recursive": true });
		disk.writeFileSync(`${folder}/node_modules/ids-only/package.json`, JSON.stringify({ "name": "ids-only" }));
		disk.writeFileSync(`${folder}/node_modules/ids-only/index.json`, JSON.stringify(["MIT"]));
		disk.writeFileSync(`${folder}/ids.js`, "module.exports = require(\"ids-only\");\n");
		assert.deepEqual(program(`${folder}/ids.js`), ["MIT"]);

		// import.meta.resolve says what a specifier names from the module, as a URL, as antfu's ESLint config asks.
		disk.writeFileSync(`${folder}/resolves.mjs`, "export const ids = import.meta.resolve(\"ids-only\");\nexport const fs = import.meta.resolve(\"node:fs\");\n");
		assert.deepEqual({
			...program(`${folder}/resolves.mjs`) as object
		}, {
			"ids": `file://${folder}/node_modules/ids-only/index.json`,
			"fs": "node:fs"
		});

		// A module loads once, however many others a program loads after it: its state is the one every require shares.
		disk.mkdirSync(`${folder}/many`);
		disk.writeFileSync(`${folder}/many/counter.js`, "globalThis.loads = (globalThis.loads ?? 0) + 1; module.exports = {};");

		for (let index = 0; index < 2001; index += 1) {
			disk.writeFileSync(`${folder}/many/${String(index)}.json`, "{}");
		}

		const many = new Runtime({ "cwd": folder }).requireFrom(`${folder}/program.js`);
		const counter = many("./many/counter.js");

		for (let index = 0; index < 2001; index += 1) {
			many(`./many/${String(index)}.json`);
		}

		assert.equal(many("./many/counter.js"), counter);
		assert.throws(() => (program("child_process") as typeof import("node:child_process")).execFileSync("git", ["status"]), { "code": "ENOSYS" });

		// A command the spawner the runtime is given runs, as the editor's run worker runs node for node-test.test.mjs, comes
		// to what it says: what the child printed, and its exit, which throws from execFileSync where it isn't 0. One it
		// can't start still fails as the system's does.
		let inherited = "";
		const stream = {
			"write": function(text: string) {
				inherited += text;
			}
		};

		childProcessShim.setSpawner((command, args, options) => (command === "node"
			? {
					"status": args[0] === "fails.js"
						? 2
						: 0,
					"stdout": "ran " + args.join(" ") + (options.input ?? "") + "\n",
					"stderr": ""
				}
			: undefined), () => ({ "stdout": stream, "stderr": stream }));

		try {
			const children = program("child_process") as typeof import("node:child_process");
			const failed = children.spawnSync("node", ["fails.js"], { "encoding": "utf8" });

			assert.equal(children.execFileSync("node", ["tests.js", "--quick"], { "encoding": "utf8" }), "ran tests.js --quick\n");
			assert.deepEqual([failed.status, failed.stdout], [2, "ran fails.js\n"]);
			assert.throws(() => children.execFileSync("node", ["fails.js"]), { "status": 2 });
			// (one that inherits the program's output prints there, as silo's tests do)
			children.spawnSync("node", ["tests.js"], { "stdio": "inherit" });
			assert.equal(inherited, "ran tests.js\n");

			// (one started without waiting runs once its input ends, then prints and closes, as git-push.ts's http-backend
			// does)
			const child = children.spawn("node", ["echo.js"]);
			let printed = "";

			child.stdout.on("data", function(chunk) {
				printed += String(chunk);
			});
			child.stdin.end(" given");
			assert.equal(await new Promise(function(resolve) {
				child.on("close", resolve);
			}), 0);
			assert.equal(printed, "ran echo.js given\n");
			assert.throws(() => children.execFileSync("git", ["status"]), { "code": "ENOSYS" });
		} finally {
			childProcessShim.setSpawner(undefined);
		}

		// A package asks the process what was started, and for a built-in by name, as util's isEntry does: Run File gives
		// the file it runs, and a built-in is what require gives.
		disk.writeFileSync(`${folder}/entry.js`, "module.exports = { \"entry\": process.argv[1], \"fs\": process.getBuiltinModule(\"node:fs\") === require(\"fs\"), \"url\": process.getBuiltinModule(\"url\") === require(\"url\"), \"package\": process.getBuiltinModule(\"ws\") };");

		assert.deepEqual(load("entry.js", ["node", `${folder}/entry.js`]), {
			"entry": `${folder}/entry.js`,
			"fs": true,
			"url": true,
			"package": undefined
		});

		// What the shim lacks of Node's fs is the disk's own, as backlog's tests make a repository in a temporary folder.
		disk.writeFileSync(`${folder}/temporary.js`, "module.exports = require(\"fs\").promises.mkdtemp(__dirname + \"/made-\");");

		const made = await (load("temporary.js") as Promise<string>);

		assert.equal(disk.statSync(made).isDirectory(), true);

		// assert's strict mode, as an inline test takes it: equal and deepEqual compare strictly, Maps by what they hold, and
		// a failure says what differs, as Node's does, so a test that fails in the editor says why.
		disk.writeFileSync(`${folder}/strict.js`, [
			"const { strict } = require(\"assert\");",
			"strict.deepEqual({ \"ran\": [0, 2] }, { \"ran\": [0, 2] });",
			"const failed = (check) => { try { check(); } catch (error) { return error; } };",
			"module.exports = [",
			"failed(() => strict.equal(1, \"1\")).name,",
			"failed(() => strict.deepEqual(new Map([[\"a\", 1]]), new Map())).name,",
			"failed(() => strict.deepEqual({ \"unseen\": \"join\" }, { \"unseen\": \"push\" })).message",
			"];"
		].join("\n"));

		const [loose, maps, message] = load("strict.js") as string[];

		assert.deepEqual([loose, maps], ["AssertionError", "AssertionError"]);
		assert.match(message, /join/u);

		// And assert itself, as a test imports it: its legacy equal and deepEqual compare loosely, as Node's do.
		disk.writeFileSync(`${folder}/legacy.js`, [
			"const assert = require(\"assert\");",
			"assert.equal(1, \"1\");",
			"assert.deepEqual({ \"ran\": [0, 2] }, { \"ran\": [\"0\", 2] });",
			"assert.notEqual(1, 2);",
			"try { assert.deepEqual({ \"ran\": [0] }, { \"ran\": [1] }); } catch (error) { module.exports = error.name; }"
		].join("\n"));

		assert.equal(load("legacy.js"), "AssertionError");

		// A CommonJS file that says import runs as it is, sloppy, as Node runs it, not as TypeScript's strict emit.
		disk.writeFileSync(`${folder}/sloppy.js`, "const word = \"import\";\nmodule.exports = (function() { return this; })() === globalThis;");
		assert.equal(load("sloppy.js"), true);

		// assert/strict is assert's strict mode, as a test that imports node:assert/strict takes it.
		disk.writeFileSync(`${folder}/subpath.js`, "module.exports = require(\"node:assert/strict\") === require(\"assert\").strict;");
		assert.equal(load("subpath.js"), true);

		// unenv's Buffer, the editor's, reads and writes base64url as Node's does, as a JWK's key is written.
		const { "Buffer": UnenvBuffer } = await import("unenv/node/internal/buffer/buffer");
		const bytes = [0xFB, 0xFF, 0x3E, 0x00];

		withBase64url(UnenvBuffer as typeof Buffer);
		assert.equal(UnenvBuffer.from(bytes).toString("base64url"), Buffer.from(bytes).toString("base64url"));
		const written = Buffer.from(bytes).toString("base64url");

		assert.deepEqual(Array.from(UnenvBuffer.from(written, "base64url")), bytes);
		assert.equal(UnenvBuffer.isEncoding("base64url"), true);

		// buffer's resolveObjectURL gives the blob URL.createObjectURL made, until it's revoked, as the editor's
		// hidden-timers.ts test reads its clock's script back. (unenv's is a stub)
		disk.writeFileSync(`${folder}/object-url.js`, [
			"const { resolveObjectURL } = require(\"buffer\");",
			"const url = URL.createObjectURL(new Blob([\"clock\"]));",
			"const kept = resolveObjectURL(url);",
			"URL.revokeObjectURL(url);",
			"module.exports = kept.text().then((text) => [text, resolveObjectURL(url)]);"
		].join("\n"));
		assert.deepEqual(await (load("object-url.js") as Promise<unknown>), ["clock", undefined]);

		// A package's timer keeps the process going until it fires, as Node's does, and so does a timers/promises wait;
		// one unref'd or cleared by its number doesn't.
		disk.writeFileSync(`${folder}/timers.js`, [
			"const { setTimeout: sleep } = require(\"timers/promises\");",
			"setTimeout(() => {}, 60000).unref();",
			"clearTimeout(Number(setTimeout(() => {}, 60000)));",
			"module.exports = sleep(10).then(() => \"slept\");"
		].join("\n"));

		const slept = load("timers.js") as Promise<string>;

		assert.notEqual(timersSet(), undefined);
		await timersSet();
		assert.equal(timersSet(), undefined);
		assert.equal(await slept, "slept");

		// A package a program looks for on disk, walking up to a node_modules as a bundler's resolver does, is installed as
		// it first looks, as one required is (D-39).
		const asked: string[] = [];

		disk.writeFileSync(`${folder}/finds.js`, [
			"const fs = require(\"fs\");",
			"const manifest = __dirname + \"/node_modules/@bablr/found/package.json\";",
			"module.exports = fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, \"utf8\")).name;"
		].join("\n"));

		const finding = new Runtime({
			"cwd": folder,
			"install": function(name) {
				asked.push(name);
				disk.mkdirSync(`${folder}/node_modules/${name}`, { "recursive": true });
				disk.writeFileSync(`${folder}/node_modules/${name}/package.json`, JSON.stringify({ "name": name }));

				return true;
			}
		});

		assert.equal(finding.requireFrom(`${folder}/finds.js`)(`${folder}/finds.js`), "@bablr/found");
		assert.deepEqual(asked, ["@bablr/found"]);

		// A package's fs and fetch are the host's, by the folder the package is in, so its calls can be decided as the
		// program's are (D-36).
		disk.mkdirSync(`${folder}/node_modules/writer`, { "recursive": true });
		disk.writeFileSync(`${folder}/node_modules/writer/index.js`, "module.exports = [require(\"node:fs\").whose, fetch.whose];");

		const hosted = new Runtime({
			"cwd": folder,
			"required": (id, from) => (id === "fs"
				? { "whose": from }
				: undefined),
			"globalsFor": (from) => ({
				"fetch": Object.assign(async () => Promise.reject(new Error("Unable to fetch.")), { "whose": from })
			})
		});

		assert.deepEqual(hosted.requireFrom(`${folder}/main.js`)("writer"), [`${folder}/node_modules/writer`, `${folder}/node_modules/writer`]);

		// A timer's ticks run as its callback returns, before the promise jobs it queued, as Node's do, and an immediate's
		// where there's no setImmediate. timers/promises' setTimeout settles with the value it's given.
		const ordered: string[] = [];
		const { nextTick } = createProcess();
		// (Node's loop, which doesn't wait on the immediate's port, kept going until it's run)
		const holding = globalThis.setInterval(() => undefined, 1000);

		await new Promise<void>(function(resolve) {
			setTimeout(function() {
				void Promise.resolve().then(() => ordered.push("timer's job"));
				nextTick(() => ordered.push("timer's tick"));
				immediate(function() {
					void Promise.resolve().then(() => ordered.push("immediate's job")).then(() => {
						resolve();
					});
					nextTick(() => ordered.push("immediate's tick"));
				});
			}, 1);
		});
		globalThis.clearInterval(holding);
		assert.deepEqual(ordered, [
			"timer's tick",
			"timer's job",
			"immediate's tick",
			"immediate's job"
		]);
		assert.equal(await (hosted.requireFrom(`${folder}/main.js`)("timers/promises") as typeof import("node:timers/promises")).setTimeout(1, "late"), "late");
	} finally {
		await files.rm(folder, { "recursive": true, "force": true });
	}
}
