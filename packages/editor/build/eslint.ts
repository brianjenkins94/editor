import type { Plugin } from "esbuild";
import type { Plugin as VitePlugin } from "vite";
import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import { isCI, isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { build } from "esbuild";

const EDITOR = url.fileURLToPath(new URL("..", import.meta.url));

// What the bundle is: ESLint and the editor's config, util/eslint's (D-49).
const ENTRY = "export { ESLint } from \"eslint\";\nexport { default as config } from \"@brianjenkins94/util/eslint\";\n";

// Where a module was, from its first node_modules on: beside the bundle, it's there again, so what it reads from its own
// folder (its package.json, TypeScript's lib files) is found.
function placedAt(file: string): string | undefined {
	const parts = file.split(/[\\/]/u);
	const at = parts.indexOf("node_modules");

	return at === -1
		? undefined
		: parts.slice(at).join("/");
}

// typescript-eslint watches no file, so what a rule reads of a type would stay as it was first read: what it'd watch is
// kept where the bundle's host can say a file changed (eslint/watched.ts), if it has a place for it.
const WATCHES: Record<string, [string, string][]> = {
	"@typescript-eslint/project-service/dist/createProjectService.js": [
		["watchDirectory: createStubFileWatcher,", "watchDirectory: globalThis.__bundleWatching?.on(globalThis.__bundleWatching.folders) ?? createStubFileWatcher,"],
		["watchFile: createStubFileWatcher,", "watchFile: globalThis.__bundleWatching?.on(globalThis.__bundleWatching.files) ?? createStubFileWatcher,"],
		["allowDefaultProject: options.allowDefaultProject,", "allowDefaultProject: (Object.assign(globalThis.__bundleWatching ?? {}, { service }), options.allowDefaultProject),"]
	],
	"@typescript-eslint/typescript-estree/dist/create-program/getWatchProgramsForProjects.js": [
		["const fileWatchCallbackTrackingMap = new Map();", "const fileWatchCallbackTrackingMap = globalThis.__bundleWatching?.files ?? new Map();"],
		["const folderWatchCallbackTrackingMap = new Map();", "const folderWatchCallbackTrackingMap = globalThis.__bundleWatching?.folders ?? new Map();"]
	]
};

// Each module where it was, under node_modules/ beside the bundle: its import.meta and its __dirname and __filename say
// so. A package's own require, made from import.meta.url or handed out by a bundler's runtime as __require, with a
// literal path, is a plain require, which esbuild follows; any other resolves what it can't find to its name, as a
// plugin asks where eslint is installed. And synckit's worker thread, which a plugin starts as it loads, starts as it's
// first called, which only a rule the config leaves off does.
const placed: Plugin = {
	"name": "placed",
	"setup": function(on) {
		// eslint-disable-next-line require-unicode-regexp -- (esbuild's filters are Go's regexps, which take no flags)
		on.onLoad({ "filter": /node_modules[\\/].*\.[cm]?js$/ }, function(args) {
			const file = placedAt(args.path);
			let contents = fs.readFileSync(args.path);

			if (file === undefined) {
				return undefined;
			}

			for (const [was, is] of Object.entries(WATCHES).find(([name]) => file.endsWith(`node_modules/${name}`))?.[1] ?? []) {
				if (!contents.includes(was)) {
					throw new Error(`typescript-eslint no longer says "${was}" in ${file}, so the editor can't tell it what changed.`);
				}

				contents = contents.replace(was, is);
			}

			const folder = path.posix.dirname(file);
			const at = (relative: string): string => `__bundlePath(__bundleUrl(${JSON.stringify("./" + relative)}))`;
			const dir = `${at(folder + "/")}.replace(/[\\\\/]$/, "")`;

			for (const [, name] of contents.matchAll(/(?:\b(?:const|let|var)\s+|[;,{(\s])([\w$]+)\s*=\s*(?:\/\*[^*]*\*\/\s*)?(?:\w+\.)?createRequire\w*\(\s*import\.meta\.url\s*\)/gu)) {
				contents = name === "require"
					? contents.replace(/(?:const|let|var)\s+require\s*=\s*(?:\w+\.)?createRequire\w*\(\s*import\.meta\.url\s*\);?/u, "")
					: contents.replaceAll(new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}\\((["'][^"']+["'])\\)`, "gu"), "require($1)");
			}

			contents = contents
				.replaceAll(/(?<![\w$.])__require\((["'][^"']+["'])\)/gu, "require($1)")
				.replaceAll(/(?<![\w$.])(?:module\.)?createRequire\d*\s*\((?!\s*\))/gu, "__bundleCreateRequire(")
				.replaceAll("import.meta.resolve(", `__bundleResolve(${JSON.stringify("./" + file)}, `)
				.replaceAll("import.meta.dirname", dir)
				.replaceAll("import.meta.filename", at(file))
				.replaceAll("import.meta.url", `__bundleUrl(${JSON.stringify("./" + file)})`);

			// (a CommonJS module, which esbuild wraps in a function, has its own)
			if (/\bmodule\.exports\b|\bexports\.\w+\s*=/u.test(contents) && /\b__(?:dirname|filename)\b/u.test(contents)) {
				contents = `var __filename = ${at(file)}, __dirname = ${dir};\n` + contents;
			}

			if (/[\\/]synckit[\\/]lib[\\/]index\.c?js$/u.test(args.path)) {
				const exported = contents.includes("export function createSyncFn(");

				contents = contents.replace(/(?:export )?function createSyncFn\(/u, "function createSyncFnNow(") + `\n${exported
					? "export "
					: ""}function createSyncFn(workerPath, options) {\n\tlet made;\n\treturn (...args) => (made ??= createSyncFnNow(workerPath, options))(...args);\n}\n`;
			}

			// (antfu's config asks whether vue, nuxt, vitepress, slidev and itself are installed: never, beside the bundle, and
			// looking everywhere they could be was half a second each, 3 s of ESLint's 7 to start)
			if (/[\\/]local-pkg[\\/]dist[\\/]index\.mjs$/u.test(args.path)) {
				const anchor = "return !!resolvePackage(name, options);";

				if (!contents.includes(anchor)) {
					throw new Error(`local-pkg's isPackageExists not found in ${file}.`);
				}

				contents = contents.replace(anchor, "return false;");
			}

			return {
				"contents": contents,
				"loader": "js",
				"resolveDir": path.dirname(args.path)
			};
		});
	}
};

// Node's built-ins, from whoever runs the bundle: almostnode's in the editor (globalThis.__nodeBuiltin), Node's own in
// Node. Each is a module that asks for it as it's first used.
const BUILTINS = new Set(builtinModules);

const builtin: Plugin = {
	"name": "builtin",
	"setup": function(on) {
		// eslint-disable-next-line require-unicode-regexp -- (as above)
		on.onResolve({ "filter": /^[a-z0-9_:/]+$/ }, function(args) {
			const name = args.path.replace(/^node:/u, "");

			return BUILTINS.has(name)
				? { "path": name, "namespace": "builtin" }
				: undefined;
		});
		// eslint-disable-next-line require-unicode-regexp -- (as above)
		on.onLoad({ "filter": /.*/, "namespace": "builtin" }, (args) => ({ "contents": `module.exports = __builtin(${JSON.stringify(args.path)});`, "loader": "js" }));
	}
};

// What can't be resolved is a package's optional import, of what a project might have (eslint-plugin-svelte, a template
// engine): left to the runtime, which hasn't it either.
const optional: Plugin = {
	"name": "optional",
	"setup": function(on) {
		// eslint-disable-next-line require-unicode-regexp -- (as above)
		on.onResolve({ "filter": /^[^./]/ }, async function(args) {
			if (args.pluginData === "probe" || args.namespace === "builtin") {
				return undefined;
			}

			const found = await on.resolve(args.path, {
				"kind": args.kind,
				"resolveDir": args.resolveDir,
				"importer": args.importer,
				"pluginData": "probe"
			});

			return found.errors.length > 0
				? { "path": args.path, "external": true }
				: undefined;
		});
	}
};

// (where the bundle is, given by its host as globalThis.__bundleBase where import.meta.url isn't where its files are)
const BANNER = [
	"const __builtin = globalThis.__nodeBuiltin ?? (await import(\"node:module\")).createRequire(import.meta.url);",
	"const __bundleBase = globalThis.__bundleBase ?? import.meta.url;",
	"const __bundleUrl = (relative) => new URL(relative, __bundleBase).href;",
	"const __bundlePath = __builtin(\"url\").fileURLToPath;",
	"const __bundleCreateRequire = (from) => { const made = __builtin(\"module\").createRequire(/^(?:file:|[a-zA-Z]:[\\\\/]|\\/)/.test(String(from)) ? from : __bundleBase); return Object.assign(made, { \"resolve\": Object.assign((id, options) => { try { return made.resolve(id, options); } catch { return id; } }, { \"paths\": made.resolve.paths }) }); };",
	"const require = __bundleCreateRequire(__bundleBase);",
	"const __bundleResolve = (from, specifier) => /^\\.{1,2}\\//.test(specifier) ? new URL(specifier, __bundleUrl(from)).href : __builtin(\"url\").pathToFileURL(__bundleCreateRequire(__bundleUrl(from)).resolve(specifier)).href;",
	"const __bundleProcess = __builtin(\"process\");",
	"const __bundleBuffer = __builtin(\"buffer\").Buffer;",
	"const __bundleSetImmediate = __builtin(\"timers\").setImmediate;",
	"const __bundleClearImmediate = __builtin(\"timers\").clearImmediate;"
].join("\n");

// Node's globals, as the host's built-ins have them: a worker has none of its own.
const GLOBALS = {
	"process": "__bundleProcess",
	"Buffer": "__bundleBuffer",
	"global": "globalThis",
	"setImmediate": "__bundleSetImmediate",
	"clearImmediate": "__bundleClearImmediate"
};

// What a bundled module reads from beside it: each package's package.json, and TypeScript's lib files and typesMap.json,
// which a type-aware lint loads. By where each is placed, with its text.
function besides(inputs: string[]): Record<string, string> {
	const files: Record<string, string> = {};

	for (const input of inputs) {
		for (let folder = path.dirname(path.resolve(EDITOR, input)); placedAt(folder)?.includes("/") === true; folder = path.dirname(folder)) {
			const manifest = path.join(folder, "package.json");

			if (fs.existsSync(manifest)) {
				files[placedAt(manifest)] = fs.readFileSync(manifest);

				break;
			}
		}
	}

	const typescript = path.dirname(url.fileURLToPath(import.meta.resolve("typescript/package.json")));

	for (const name of fs.readdirSync(path.join(typescript, "lib"))) {
		if (/^lib\..*\.d\.ts$|^typesMap\.json$/u.test(name)) {
			files[placedAt(path.join(typescript, "lib", name))] = fs.readFileSync(path.join(typescript, "lib", name));
		}
	}

	return files;
}

// How the bundle is made: this file, hashed, whichever way its lines end. Not the packages in it, whose versions float.
const HERE = url.fileURLToPath(import.meta.url);
const madeBy = (): string => createHash("sha256").update(fs.readFileSync(HERE).replaceAll("\r\n", "\n")).digest("hex").slice(0, 12);

export function eslintMadeBy(): VitePlugin {
	const id = "editor:eslint-made-by";

	return {
		"name": "eslint-made-by",
		"resolveId": (source) => (source === id
			? `\0${id}`
			: undefined),
		"load": function(moduleId) {
			if (moduleId !== `\0${id}`) {
				return undefined;
			}

			this.addWatchFile(HERE);

			return `export default ${JSON.stringify(madeBy())};`;
		}
	};
}

// The bundle ESLint's worker loads (eslint/worker.ts), into `out`: bundle.mjs, files.json, what it reads beside it, and
// made-by.json, for an editor served in this one to tell whether it can load it too.
// Minified in CI only, so a stack read while developing names its lines. What it was made from, by file.
export async function eslintBundle(out: string): Promise<string[]> {
	const result = await build({
		"stdin": { "contents": ENTRY, "resolveDir": EDITOR, "loader": "js" },
		"absWorkingDir": EDITOR,
		"bundle": true,
		"platform": "node",
		"format": "esm",
		"outfile": path.join(out, "bundle.mjs"),
		"banner": { "js": BANNER },
		"define": GLOBALS,
		"plugins": [builtin, placed, optional],
		"minify": isCI,
		// (what a package reads of its own classes' and functions' names, minified too)
		"keepNames": true,
		"metafile": true,
		"logLevel": "error"
	});

	fs.writeFileSync(path.join(out, "files.json"), JSON.stringify(besides(Object.keys(result.metafile.inputs))));

	fs.writeFileSync(path.join(out, "made-by.json"), JSON.stringify(madeBy()));

	return [HERE, ...Object.keys(result.metafile.inputs).map((input) => path.resolve(EDITOR, input))];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { ESLint } = await import("eslint");
	const { "default": config } = await import("@brianjenkins94/util/eslint");
	const out = await fs.mkdtemp(path.join(fs.tmpdir(), "eslint-bundle-"));

	try {
		await eslintBundle(out);

		assert.equal(JSON.parse(fs.readFileSync(path.join(out, "made-by.json"))), madeBy());

		const files = JSON.parse(fs.readFileSync(path.join(out, "files.json"))) as Record<string, string>;

		for (const [file, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(out, file)), { "recursive": true });
			fs.writeFileSync(path.join(out, file), text);
		}

		// The bundle lints as ESLint installed does, with the same config: what's written for the editor's root, as the
		// editor's linted files are.
		const bundled = await import(url.pathToFileURL(path.join(out, "bundle.mjs")).href) as { "ESLint": typeof ESLint; "config": typeof config };
		const text = "var unused = 1;\nexport const said = \"said\" + unused;\n";
		const filePath = path.join(path.dirname(EDITOR), "..", "linted.js");
		const messages = async (eslint: ESLint): Promise<string[]> => (await eslint.lintText(text, { "filePath": filePath }))[0].messages.map(({ line, ruleId }) => `${String(line)} ${String(ruleId)}`);
		const installed = await messages(new ESLint({ "overrideConfigFile": true, "overrideConfig": config }));

		assert.ok(installed.length > 0);
		assert.deepEqual(await messages(new bundled.ESLint({ "overrideConfigFile": true, "overrideConfig": bundled.config })), installed);
	} finally {
		await fs.rm(out, { "recursive": true, "force": true });
	}
}
