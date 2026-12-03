import type { Plugin } from "vite";
import { execFileSync } from "node:child_process";
import * as url from "node:url";
import { stripVTControlCharacters } from "node:util";
import { isCI, isEntry } from "@brianjenkins94/util/env";
import { buildPackage } from "@brianjenkins94/util/vite/build";
import { polyfillNode } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { createLogger } from "vite";
import { editorTypesPlugin, editorVersionsPlugin } from "./build/package-types";
import { editorSettingsDefaultsPlugin, editorWorkspacePlugin } from "./build/snapshot";
import { buildServiceWorker, staticHostPlugin } from "./build/static-host";
import { vscodePlugin, workbenchPreloadPlugin } from "./build/vite";

export const root = url.fileURLToPath(new URL(".", import.meta.url));

const SHARED_PACKAGES = ["@brianjenkins94/util", "@brianjenkins94/hub", "@brianjenkins94/observability", "@brianjenkins94/almostnode", "@awesome.me/webawesome"];

const KNOWN_WARNINGS = [/has been externalized for browser compatibility, imported by "[^"]*[\\/]@brianjenkins94[\\/]util[\\/]/u, /\[EVAL\][\s\S]*[\\/](?:almostnode|vm-browserify)[\\/]/u];

const sourcemap: boolean | "hidden" = !isCI || (process.env["SOURCE_MAPS"] === "hidden" ? "hidden" : false);

export const logger = createLogger();

for (const level of ["warn", "warnOnce"] as const) {
	const say = logger[level].bind(logger);

	logger[level] = (message, options) => {
		if (!KNOWN_WARNINGS.some((known) => known.test(stripVTControlCharacters(message)))) {
			say(message, options);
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
		"resolveId": (source) => (source === id ? `\0${id}` : undefined),
		"load": (moduleId) => (moduleId === `\0${id}` ? `export default ${JSON.stringify(release)};` : undefined)
	};
}

export function hostPlugins(): Plugin[] {
	return [
		releasePlugin(),
		polyfillNode(["fs", "path", "url", "util", "buffer"]),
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
		editorWorkspacePlugin(),
		editorTypesPlugin(),
		editorVersionsPlugin(),
		vscodePlugin(),
		workbenchPreloadPlugin()
	];
}

export async function preBuild(): Promise<void> {
	await buildPackage(root, {
		"customLogger": logger,
		"base": "./",
		"plugins": [editorSettingsDefaultsPlugin(), polyfillNode(["path", "url", "buffer"])],
		"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
		"resolve": { "dedupe": SHARED_PACKAGES, "alias": { "node:util": "@pkgjs/parseargs" } },
		"build": {
			"outDir": "dist",
			"emptyOutDir": false,
			"minify": isCI,
			"sourcemap": sourcemap,
			"rollupOptions": {
				"input": { "workbench": "workbench/workbench-entry.tsx" },
				"external": ["@brianjenkins94/monaco-vscode-api/main"],
				"output": { "chunkFileNames": "[name].js", "keepNames": true, "paths": { "@brianjenkins94/monaco-vscode-api/main": "./main.js" } }
			}
		}
	});

	await buildServiceWorker(root, logger);
}

async function hostBuild(): Promise<void> {
	await buildPackage(root, {
		"customLogger": logger,
		"base": "./",
		"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
		"resolve": { "dedupe": ["preact", "preact/hooks", "preact/jsx-runtime", ...SHARED_PACKAGES] },
		"build": { "outDir": "../../docs", "emptyOutDir": false },
		"plugins": [...hostPlugins(), staticHostPlugin()]
	});
}

if (isEntry(import.meta)) {
	await preBuild();
	await hostBuild();
}
