import type { BuildOptions, Plugin, PluginOption, Rolldown, ViteDevServer } from "vite";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import { stripVTControlCharacters } from "node:util";
import { isCI, isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { buildPackage } from "@brianjenkins94/util/vite/build";
import { inlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";
import { polyfillNode } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { build, createLogger } from "vite";
import { bablr } from "./build/bablr";
import { capabilitiesFiles } from "./build/capabilities";
import { commandTap, TAPPED_VSCODE } from "./build/command-tap";
import { countAhead, coverage, scriptText } from "./build/coverage";
import { eslintBundle, eslintMadeBy } from "./build/eslint";
import { historyFiles } from "./build/history";
import { dropBuilt, keepBuilt, keptBuilt, savedSince } from "./build/kept";
import { editorTypesPlugin } from "./build/package-types";
import { playwrightPlugin } from "./build/playwright";
import { editorSettingsDefaultsPlugin, editorWorkspacePlugin } from "./build/snapshot";
import { filesOf, isMadeFrom, madeFrom } from "./build/made-from";
import type { MadeFrom } from "./build/made-from";
import { buildServiceWorker, staticHostPlugin } from "./build/static-host";
import { vscodePlugin, workbenchPreloadPlugin } from "./build/vite";

export const root = url.fileURLToPath(new URL(".", import.meta.url));
const resolvePath = (relative: string): string => url.fileURLToPath(new URL(relative, import.meta.url));

// (TypeScript too: tsval and almostnode each import it, and one copy is 9 MB)
const SHARED_PACKAGES = [
	"@brianjenkins94/util",
	"@brianjenkins94/hub",
	"@brianjenkins94/observability",
	"almostnode",
	"@awesome.me/webawesome",
	"typescript"
];

const SELDOM_COMPILES = ["run/thread.ts", "eslint/worker.ts"];

const KNOWN_WARNINGS = [/has been externalized for browser compatibility, imported by "[^"]*[\\/]@brianjenkins94[\\/]util[\\/]/u, /\[EVAL\][\s\S]*[\\/]vm-browserify[\\/]/u];

const sourcemap: boolean | "hidden" = !isCI || (process.env["SOURCE_MAPS"] === "hidden"
	? "hidden"
	: false);

export const logger = createLogger();

for (const level of ["warn", "warnOnce"] as const) {
	const say = logger[level].bind(logger);

	logger[level] = (message, options) => {
		if (!KNOWN_WARNINGS.some((known) => known.test(stripVTControlCharacters(message)))) {
			say(message, options);
		}
	};
}

const MODULE_PROCESS_SHIM = "var process=globalThis.process||{\"env\":{},\"argv\":[],\"platform\":\"browser\",\"cwd\":function(){return \"/\";}};";

// What every build of the editor's code takes, the workbench, its workers, the extensions and the dev server: its
// modules counted, and their inline tests left out.
function counting(): PluginOption[] {
	return [
		...coverage(),
		scriptText(),
		inlineTests()
	];
}

// What the workbench is made from, workers and extensions too, whichever build of its own reads it, and what it made.
const read = new Set<string>();
const made = new Set<string>();

function countingRead(): PluginOption[] {
	return [
		...counting(),
		{
			"name": "reading",
			"enforce": "pre",
			// (as it's read, so one that doesn't parse is among them)
			"transform": function(_code, id) {
				read.add(id.split("?")[0]);
			}
		}
	];
}

async function bundleCode(folder: string, file: string, id: string, format: "cjs" | "es" | "iife", externals: string[] | ((source: string, importer: string | undefined) => boolean), plugins: Plugin[] = [], banner?: string): Promise<string> {
	const dir = url.fileURLToPath(new URL(`./${folder}/`, import.meta.url));
	const output = await build({
		"configFile": false,
		"logLevel": "silent",
		"root": root,
		"resolve": { "dedupe": SHARED_PACKAGES },
		"plugins": [
			...countingRead(),
			...plugins
		],
		"build": {
			"write": false,
			"minify": isCI,
			"sourcemap": isCI ? false : "inline",
			"target": "esnext",
			"lib": {
				"entry": dir + file,
				"formats": [format],
				"fileName": id,
				...format === "iife"
					? {
							"name": id.replaceAll("-", "_")
						}
					: {}
			},
			"rollupOptions": {
				"external": externals,
				"output": {
					"codeSplitting": false,
					"keepNames": true,
					...banner === undefined
						? {}
						: { "banner": banner }
				}
			}
		}
	}) as Rolldown.RolldownOutput[];

	return output[0].output.find((chunk) => chunk.type === "chunk")?.code ?? "";
}

// An extension of the editor's, bundled from its folder, with what else it serves beside its bundle (`more`, given what
// bundles a file of its folder as an ES module).
function bundledExtension(name: string, more?: (bundle: (file: string, id: string, format?: "es" | "iife") => Promise<string>) => Promise<Record<string, string | Uint8Array>>): Plugin {
	const virtual = `${name}:extension`;
	const resolved = "\0" + virtual;
	const folder = `extensions/${name}`;

	return {
		"name": `${name}-extension`,
		"resolveId": (source) => (source === virtual
			? resolved
			: undefined),
		"load": async function(moduleId) {
			if (moduleId !== resolved) {
				return undefined;
			}

			// (it's bundled by a build of its own, so what that reads is watched here, for the workbench to be built again)
			const watch = (file: string): void => {
				this.addWatchFile(file);
			};

			const watched: Plugin = {
				"name": "watched",
				"enforce": "pre",
				"transform": function(_code, id) {
					if (path.isAbsolute(id) && !id.includes("/node_modules/")) {
						watch(id.split("?")[0]);
					}
				}
			};

			watch(resolvePath(`./${folder}/package.json`));

			const code = await bundleCode(folder, "extension.ts", "extension", "cjs", (source, importer) => source === "vscode" && importer === TAPPED_VSCODE, [
				commandTap(name),
				watched
			], MODULE_PROCESS_SHIM);
			const entry = `extension-${createHash("sha256").update(code).digest("hex").slice(0, 8)}.js`;
			// (its "type" is for tsx, which runs its inline tests as ES modules: the bundle is CommonJS, so it goes)
			const manifest = {
				...JSON.parse(fs.readFileSync(resolvePath(`./${folder}/package.json`))) as Record<string, unknown>,
				"type": undefined,
				"browser": entry
			};

			this.emitFile({ "type": "asset", "fileName": `${folder}/${entry}`, "source": code });
			this.emitFile({ "type": "asset", "fileName": `${folder}/package.json`, "source": JSON.stringify(manifest, null, "\t") + "\n" });

			for (const [file, source] of Object.entries(await more?.(async (file, id, format = "es") => bundleCode(folder, file, id, format, [], [watched], MODULE_PROCESS_SHIM)) ?? {})) {
				this.emitFile({ "type": "asset", "fileName": `${folder}/${file}`, "source": source });
			}

			return `export default ${JSON.stringify({ "base": `./${folder}/`, "manifest": manifest })};`;
		}
	};
}

function releasePlugin(): Plugin {
	const id = "editor:release";
	let release = "dev";

	try {
		release = execFileSync("git", ["rev-parse", "--short", "HEAD"], { "encoding": "utf8" }).trim();
	} catch {
	}

	return {
		"name": "editor-release",
		"resolveId": (source) => (source === id
			? `\0${id}`
			: undefined),
		"load": (moduleId) => (moduleId === `\0${id}`
			? `export default ${JSON.stringify(release)};`
			: undefined)
	};
}

// The dev server builds ESLint's bundle as a page first asks for it, so it opens without waiting for that: seconds on a
// machine, and two minutes in the editor (F-133).
function eslintPlugin(): Plugin {
	let built: Promise<void> | undefined;

	return {
		"name": "eslint-bundle",
		"configureServer": function(server) {
			server.middlewares.use(function(req, _res, next) {
				if (!/\/eslint\/(?:bundle\.mjs|files\.json|made-by\.json)(?:\?|$)/u.test(req.url ?? "")) {
					next();

					return;
				}

				built ??= buildESLint(true);
				built.then(() => {
					next();
				}, (error: unknown) => {
					// (asked again, it's tried again)
					built = undefined;
					next(error);
				});
			});
		}
	};
}

export function hostPlugins(): PluginOption[] {
	return [
		releasePlugin(),
		...counting(),
		polyfillNode(["fs", "path", "url", "util", "buffer"]),
		{
			"name": "service-worker",
			// (dev serves the service worker from its TypeScript, at the name the build gives it, which app/coi.ts registers)
			"configureServer": function(server) {
				server.middlewares.use(function(req, _res, next) {
					req.url = req.url?.replace(/\/coi-serviceworker\.js(?=\?|$)/u, "/coi-serviceworker.ts");
					next();
				});
			}
		},
		{
			"name": "coi-headers",
			"configureServer": function(server) {
				server.middlewares.use(function(_req, res, next) {
					res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
					res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
					next();
				});
			}
		},
		eslintPlugin(),
		playwrightPlugin(),
		editorWorkspacePlugin(),
		editorTypesPlugin(),
		vscodePlugin(),
		workbenchPreloadPlugin()
	];
}

// (almostnode takes these built-ins from the bundle, so it has one copy of each: lib's util/node module of its name, or,
// where util/node has none, Node's names throwing when they're called)
const NODE_POLYFILLS = [
	"assert",
	"async_hooks",
	"buffer",
	"cluster",
	"crypto",
	"dgram",
	"diagnostics_channel",
	"dns",
	"domain",
	"events",
	"http2",
	"https",
	"inspector",
	"os",
	"path",
	"perf_hooks",
	"querystring",
	"readline",
	"stream",
	"string_decoder",
	"tls",
	"tty",
	"url",
	"util",
	"v8",
	"vm",
	"zlib"
];

// How the builds are made: code this process has loaded, so a change to it is in what it makes only once it's started again.
function buildCode(): string[] {
	return [
		"./dev.ts",
		"./build.ts",
		...fs.readdirSync(resolvePath("./build")).map((file) => `./build/${file}`),
		"../playwright/src/page-script.ts"
	].map(resolvePath);
}

// What the builds are made from that isn't a module of theirs: how they're made, and the files their plugins read.
function builders(): string[] {
	return [
		...buildCode(),
		...[
			"./settings-defaults.jsonc",
			"../bablr-language-ts/package.json",
			...fs.readdirSync(resolvePath("./extensions")).map((name) => `./extensions/${name}/package.json`)
		].map(resolvePath)
	];
}

async function buildESLint(watch: boolean): Promise<void> {
	if (watch && keptBuilt("eslint") !== undefined) {
		return;
	}

	logger.info("building ESLint's bundle...");

	const out = path.join(root, "dist", "eslint");
	const since = Date.now();

	keepBuilt("eslint", since, await eslintBundle(out), ["bundle.mjs", "files.json", "made-by.json"].map((file) => path.join(out, file)));
}

// What's served beside the editor's page, built.
async function preBuild(): Promise<void> {
	await buildESLint(false);
	await buildWorkbench(false);
	await buildServiceWorker(root, logger);
}

// The workbench a dev server serves, and builds again as it changes: as it was built, if nothing it's made from has
// changed since; the one of the editor it's served in, if that's made from the same files; or built now. One that isn't
// built now is as one of its files first changes, as rolldown builds it again once it's watching.
export function servedWorkbench(): { "plugin": Plugin; "ready": () => Promise<void> } {
	let use: "building" | "outer" | "own" | undefined;
	let server: ViteDevServer | undefined;
	let building: Promise<void> | undefined;

	async function build(): Promise<void> {
		use = "building";
		await buildWorkbench(true, function() {
			use = "own";
		});
	}

	function buildOnChange(watched: string[]): void {
		const code = new Set(buildCode());
		const files = new Set(watched.map((file) => path.resolve(file)).filter((file) => !code.has(file)));

		server.watcher.add(watched);
		server.watcher.on("all", function changed(_event, file) {
			if (files.has(path.resolve(file))) {
				server.watcher.off("all", changed);
				logger.info(`building the workbench: ${path.relative(root, file)} changed...`);
				building = build();
			}
		});
	}

	function decide(outer: MadeFrom): void {
		const kept = keptBuilt("workbench");

		if (kept !== undefined) {
			use = "own";
			logger.info("the workbench is as it was built: nothing it's made from has changed");
			buildOnChange(kept);
		} else if (isMadeFrom(outer)) {
			use = "outer";
			logger.info("the workbench is this editor's: it's made from the same files");
			const files = filesOf(outer);
			const how = new Set(builders());

			buildOnChange(files);
			// (the editor being opened has this process to itself for a while first)
			setTimeout(() => void countAhead(files.filter((file) => !how.has(file))), 20_000);
		} else {
			logger.info("building the workbench...");
			building = build();
		}
	}

	return {
		"plugin": {
			"name": "served-workbench",
			"configureServer": function(served) {
				server = served;
				const code = new Set(buildCode());

				served.watcher.add([...code]);
				served.watcher.on("change", function(file) {
					if (code.has(path.resolve(file))) {
						logger.warn(`${path.basename(file)} is how the editor's built: start the dev server again to build it that way`);
					}
				});
				served.middlewares.use(function(req, res, next) {
					if (req.method !== "POST" || !/\/__vscode__\/workbench(?:\?|$)/u.test(req.url ?? "")) {
						next();

						return;
					}

					void (async function() {
						let asked = "";

						for await (const piece of req) {
							asked += String(piece);
						}

						if (use === undefined) {
							decide(JSON.parse(asked) as MadeFrom);
						}

						res.setHeader("content-type", "application/json");
						res.end(JSON.stringify({ "use": use }));
					})().catch(next);
				});
			}
		},
		"ready": async function() {
			decide({});
			await building;
		}
	};
}

// A worker is a build of its own, so one that seldom compiles has TypeScript only once it does (run/typescript.ts).
function typescriptAsNeeded(): Plugin {
	let seldom = false;

	return {
		"name": "typescript-as-needed",
		"enforce": "pre",
		"buildStart": function({ input }) {
			seldom = SELDOM_COMPILES.some((worker) => Object.values(input).some((each) => path.resolve(root, each.split("?")[0]) === resolvePath(worker)));
		},
		"resolveId": function(id) {
			return seldom && id === "typescript"
				? resolvePath("./run/typescript.ts")
				: undefined;
		}
	};
}

// Watched, the workbench is built again as a file it reaches changes, and a worker keeps one name, so an edit to Run
// File's worker or to tsval reaches the next run in a page already open.
async function buildWorkbench(watch: boolean, onBuilt?: () => void): Promise<void> {
	const again = path.join(root, "dist", "again");

	// (until it's built whole: one stopped halfway is of neither)
	dropBuilt("workbench");

	if (watch) {
		fs.mkdirSync(path.dirname(again), { "recursive": true });
		fs.writeFileSync(again, "");
	}

	const built = await buildPackage(root, {
		"customLogger": logger,
		"base": "./",
		"plugins": [
			...countingRead(),
			bundledExtension("bridge"),
			bundledExtension("insights"),
			bundledExtension("margin"),
			bundledExtension("capabilities", capabilitiesFiles),
			bundledExtension("history", historyFiles),
			editorSettingsDefaultsPlugin(),
			// (reflow-ts asks which step it's in only as the step begins, before any await, so what it asks carries none: the
			// programs' own, almostnode's, changes every promise of the page to; ahead of the polyfills, which have none)
			{
				"name": "reflow",
				"enforce": "pre",
				"resolveId": function(id, importer) {
					return id === "node:async_hooks" && /[\\/]reflow-ts[\\/]/u.test(importer ?? "")
						? resolvePath("./workbench/saves/step-storage.ts")
						: undefined;
				}
			},
			polyfillNode(NODE_POLYFILLS),
			{
				"name": "made",
				"buildStart": function() {
					if (watch) {
						this.addWatchFile(again);
					}
				},
				"writeBundle": function(_options, bundle) {
					const from = path.join(root, "dist", "made-from.json");

					made.clear();

					for (const file of Object.keys(bundle)) {
						made.add(path.join(root, "dist", file));
					}

					// (for an editor served in this one to tell whether it can open this workbench: servedWorkbench)
					fs.writeFileSync(from, JSON.stringify(madeFrom([...builders(), ...read])));
					made.add(from);
				}
			}
		],
		// WORKAROUND: with `process` polyfilled, TypeScript takes the workbench for Node unless `process.browser` says otherwise.
		"define": { "process.browser": "true" },
		"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
		// `node:fs` is the workspace's ZenFS, so code that reads the disk, through util/fs or as almostnode does, reads the
		// workspace (`node:fs/promises` too). One copy of it, found from here, whoever imports it: it's where the workspace is mounted.
		"resolve": {
			"dedupe": [...SHARED_PACKAGES, "@zenfs/core", "@pkgjs/parseargs"],
			"alias": {
				"node:fs": "@zenfs/core",
				// Nothing can be spawned here, so starting a process fails with ENOSYS, as in almostnode: code that spawns, like
				// backlog's git, takes its way without.
				"node:child_process": resolvePath("../almostnode/shims/child_process.ts")
			}
		},
		// A worker is built with plugins of its own: the workbench's polyfills and counting.
		"worker": {
			"format": "es",
			"plugins": () => [
				...countingRead(),
				bablr(),
				eslintMadeBy(),
				typescriptAsNeeded(),
				playwrightPlugin(),
				polyfillNode(NODE_POLYFILLS)
			],
			"rolldownOptions": watch
				? {
						"output": {
							"entryFileNames": (chunk) => "assets/" + path.relative(root, chunk.facadeModuleId.split("?")[0]).replace(/\.\w+$/u, "").replaceAll(/\W+/gu, "-") + ".js"
						}
					}
				: {}
		},
		"build": {
			// (in the editor rolldown watches by asking for each file's stats, every 100 ms unless told otherwise, and Vite passes on
			// only what's given as chokidar's, which its types leave out)
			"watch": watch
				? { "chokidar": { "interval": 2000 } } as BuildOptions["watch"]
				: null,
			"outDir": "dist",
			"emptyOutDir": false,
			"minify": isCI,
			"sourcemap": sourcemap,
			"rollupOptions": {
				"input": {
					"workbench": "workbench/workbench-entry.tsx",
					"run-host": "run/host/frame.ts",
					"type-server": "type-server/index.ts"
				},
				"preserveEntrySignatures": "strict",
				"external": ["@brianjenkins94/monaco-vscode-api/main"],
				"output": {
					"chunkFileNames": "[name].js",
					"keepNames": true,
					"paths": { "@brianjenkins94/monaco-vscode-api/main": "./main.js" }
				}
			}
		}
	});

	if (watch) {
		await new Promise<void>(function(resolve) {
			let since = Date.now();
			let watched = new Set<string>();

			(built as Rolldown.RolldownWatcher).on("event", function(event) {
				if (event.code === "BUNDLE_START") {
					since = Date.now();
					dropBuilt("workbench");
				} else if (event.code === "BUNDLE_END") {
					keepBuilt("workbench", since, [...builders(), ...read], [...made]);
					onBuilt?.();
				} else if (event.code === "ERROR") {
					logger.error("the workbench didn't build: it's built again as what it's made from is saved");
				} else if (event.code === "END") {
					// (it watches a file only once it has built with it, so what was saved meanwhile it's told of)
					if (savedSince([...read].filter((file) => !watched.has(file)), since).length > 0) {
						fs.writeFileSync(again, String(since));
					}

					watched = new Set(read);

					resolve();
				}
			});
		});
	}
}

async function hostBuild(): Promise<void> {
	await buildPackage(root, {
		"customLogger": logger,
		"base": "./",
		"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
		"resolve": {
			"dedupe": [
				"preact",
				"preact/hooks",
				"preact/jsx-runtime",
				...SHARED_PACKAGES
			]
		},
		"build": { "outDir": "../../docs", "emptyOutDir": false },
		"plugins": [
			...hostPlugins(),
			staticHostPlugin()
		]
	});
}

if (isEntry(import.meta)) {
	await preBuild();
	await hostBuild();
}
