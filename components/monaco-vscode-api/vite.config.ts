import * as url from "node:url";
import { isCI } from "@brianjenkins94/util/env";
import { defaults } from "@brianjenkins94/util/vite/defaults";
import type { Plugin, Rolldown } from "vite";
import { mergeConfig, runnerImport } from "vite";

// Inherits the repo's shared build defaults (esnext, [name].js, cleaned outDir) and bundles
// main.ts (the customized workbench) + all of its monaco-vscode-api dependencies into a
// self-contained, minified ES build under dist/, so consumers import the finished artifact
// rather than raw source.
const WEBVIEW_WORKER = /^webview\/service-worker-[\w-]+\.js$/u;

// The component's own modules counted, in its workers too, as the editor's are (packages/editor/build/coverage.ts;
// COVERAGE=0 builds without), so a run's evidence says what of them it ran; not the demo it's built beside (install.sh
// fetches it, and it isn't the repository's). Through Vite's runner, as coverage.ts's imports name no extension and Node
// refuses those.
const { coverage } = process.env["COVERAGE"] === "0" ? { "coverage": (): Plugin[] => [] } : (await runnerImport<{ "coverage": () => Plugin[] }>(url.fileURLToPath(new URL("../../packages/editor/build/coverage.ts", import.meta.url)))).module;
const counted = (): Plugin[] => coverage().map((plugin) => ({ ...plugin, "transform": (code: string, id: string) => (id.includes("/demo/") ? undefined : (plugin.transform as (code: string, id: string) => unknown)(code, id)) }) as Plugin);

export default mergeConfig(defaults, {
	// Relative base so emitted asset URLs (e.g. the codicon font, `url(./codicon.ttf)`) resolve
	// relative to wherever the bundle is served rather than the origin root. Consumers mount this
	// under a sub-path (the workbench iframe serves it at `/__vscode__/`); with the default base `/`,
	// `url(/codicon.ttf)` would escape that prefix and 404.
	"base": "./",
	"build": {
		// Minified in CI, by vite's own (oxc) minifier — fast, and within the default node heap; left readable locally,
		// beside the sourcemaps below. Nothing in the build depends on it either way.
		"minify": isCI,
		// Sourcemaps for local debugging; in CI only hidden ones, when production's deploy asks (SOURCE_MAPS=hidden), to
		// keep per release outside the site (packages/api/scripts/keep-source-maps.ts). drop-sourcemaps below strips
		// the ~62MB of copied @codingame maps in CI either way.
		"sourcemap": !isCI || (process.env["SOURCE_MAPS"] === "hidden" ? "hidden" : false),
		"rollupOptions": {
			"input": { "main": "main.ts" },
			// Bundle everything; nothing is externalized. Output naming (deterministic content-hashed chunks +
			// assets, readable `main` entry) comes from the shared @brianjenkins94/util/vite/defaults.
			"preserveEntrySignatures": "strict",
			"output": {
				// VS Code's webview page, its frame's and its service worker in a folder of their own: a worker takes every page
				// in its folder and below, and beside the workbench's it took the workbench, whose package requests (the editor's
				// own worker's, coi-serviceworker.js) were a 404 from the first webview on (a Markdown preview), reloads included.
				"assetFileNames": (asset) => (asset.originalFileNames.some((file) => /\/webview\/browser\/pre\//u.test(file)) ? "webview/[name]-[hash][extname]" : "[name]-[hash][extname]")
			}
		}
	},
	// VS Code turns text into bytes with a global Buffer where it finds one, and TextEncoder where it doesn't. A browser has
	// none, but the page has a polyfill there, for isomorphic-git, which writes a byte at a time into an array: a run's
	// messages to the extension hosts held the editor still for seconds (F-133). So VS Code sees what the browser has.
	"define": { "Buffer": "undefined" },
	"worker": { "plugins": counted },
	"plugins": [
		...counted(),
		{
			// monaco-vscode-api ships CSS that must be loaded as inline strings, not injected stylesheets.
			"name": "load-vscode-css-as-string",
			"enforce": "pre",
			"resolveId": async function(source, importer, options) {
				const resolved = await this.resolve(source, importer, options);

				if (resolved !== null && resolved.id.match(/node_modules\/(@codingame\/monaco-vscode|vscode|monaco-editor).*\.css$/u) !== null) {
					return { ...resolved, "id": resolved.id + "?inline" };
				}

				return undefined;
			}
		},
		{
			// Stub VS Code's cosmetic default-extension assets — none of which the editor uses:
			//   • ~1.5MB of accessibility audio cues (.mp3) → silent `data:audio/mpeg`
			//   • ~2.3MB of Getting Started / walkthrough splash graphics + theme-preview / extension-icon
			//     images (.svg/.png) → a 1×1 transparent GIF (graceful, not a broken image)
			// Each is referenced as `new URL("./asset.<ext>", import.meta.url)`, which vite would otherwise emit
			// + ship. Rewrite them BEFORE vite's asset-import-meta-url transform (enforce: pre) so nothing is
			// emitted. Core UI is unaffected — codicons and the seti file-icons are FONTS, not these. (Same trick
			// as the retired esbuild build's importMetaUrlPlugin.)
			"name": "stub-cosmetic-assets",
			"enforce": "pre",
			"transform": function(code) {
				if (!(/\.(mp3|svg|png)\b/u).test(code)) {
					return null;
				}

				const stubbed = code
					.replace(
						/new URL\(\s*(['"])[^'"]+\.mp3\1\s*,\s*import\.meta\.url\s*\)/gu,
						"new URL(\"data:audio/mpeg;base64,\")"
					)
					.replace(
						/new URL\(\s*(['"])[^'"]+\.(?:svg|png)\1\s*,\s*import\.meta\.url\s*\)/gu,
						"new URL(\"data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==\")"
					);

				return stubbed === code ? null : { "code": stubbed, "map": null };
			}
		},
		{
			// A background-tokenization result for a model closed while it was on its way. Upstream's
			// `setTokensAndStates` awaits a dynamic import the first time each controller gets a result; a model
			// disposed in that gap (an editor opened and closed quickly) is then written to, and throws an unhandled
			// "Model is disposed!". Drop the result instead: the controller is going too. Fails loudly if upstream's
			// shape changes (then check whether it guards this itself).
			"name": "tokens-for-a-disposed-model",
			"enforce": "pre",
			"transform": function(code, id) {
				if (!id.endsWith("/textMateWorkerTokenizerController.js")) {
					return null;
				}

				const anchor = /this\._initialState = INITIAL;\s*\}/u;

				if (!anchor.test(code)) {
					throw new Error("tokens-for-a-disposed-model: setTokensAndStates' import of applyStateStackDiff not found in " + id);
				}

				return { "code": code.replace(anchor, (found) => found + "\n        if (this._model.isDisposed()) {\n            return;\n        }"), "map": null };
			}
		},
		{
			// A log file's writes, one at a time. Upstream's FileLogger appends by reading the whole file and writing it
			// back, and an extension's log channel, while shown, flushes it after every record past its throttle: two
			// flushes read the same content, and the one that writes last drops the other's records. A file that shrinks
			// that way restarts the Output's reading of it, and its filter then hides the wrong lines (the Editor Log's
			// spec, F-20). Fails loudly if upstream's shape changes (then check whether it serializes them itself).
			"name": "log-flushes-one-at-a-time",
			"enforce": "pre",
			"transform": function(code, id) {
				if (!id.endsWith("/vs/platform/log/common/fileLog.js")) {
					return null;
				}

				const anchor = /\n(\s*)async flush\(\) \{/u;

				if (!anchor.test(code)) {
					throw new Error("log-flushes-one-at-a-time: FileLogger's flush not found in " + id);
				}

				return {
					"code": code.replace(anchor, "\n$1flush() {\n$1    this.flushed = (this.flushed ?? Promise.resolve()).then(() => this.flushNow(), () => this.flushNow());\n$1    return this.flushed;\n$1}\n$1async flushNow() {"),
					"map": null
				};
			}
		},
		{
			// VS Code's webview service worker controls the workbench's frames (it's served from the same folder), and it
			// holds a request to another `localhost:<port>` for a webview port mapping. A worker's request has no webview to
			// ask — upstream skips the error for it but still waits on the never-sent ask, so the request takes its 30s
			// timeout: an extension served from localhost (editor-contrib's, under development) took 30s to load. Fetch it
			// straight away instead. The worker is an asset (copied, not transformed), so it's patched as emitted; fails
			// loudly if upstream's shape changes (then check whether it handles this itself).
			"name": "localhost-requests-from-workers",
			"generateBundle": function(_options, bundle: Rolldown.OutputBundle) {
				const worker = Object.values(bundle).find((output) => output.type === "asset" && WEBVIEW_WORKER.test(output.fileName));

				if (worker?.type !== "asset") {
					throw new Error("localhost-requests-from-workers: no service-worker asset in the bundle");
				}

				const source = String(worker.source);
				// processLocalhostRequest's (the resource handler has the same check, answering notFound)
				const anchor = /if \(!webviewId && client\.type !== 'worker' && client\.type !== 'sharedworker'\) \{(\s*)console\.error\('Could not resolve webview id'\);(\s*)return fetch\(event\.request\);/u;

				if (!anchor.test(source)) {
					throw new Error("localhost-requests-from-workers: processLocalhostRequest's webview-id check not found in " + worker.fileName);
				}

				worker.source = source.replace(anchor, "if (!webviewId) {$1if (client.type !== 'worker' && client.type !== 'sharedworker') { console.error('Could not resolve webview id'); }$2return fetch(event.request);");
			}
		},
		{
			// A webview's frames are asked of the host directly (their worker answers only for their resources), and on one
			// that can't send the isolation headers — GitHub Pages — a frame without them in an isolated page is refused. So
			// their worker adds them, as coi-serviceworker.js does for the rest of the site (Safari has no `credentialless`).
			"name": "isolated-webview-frames",
			"generateBundle": function(_options, bundle: Rolldown.OutputBundle) {
				const worker = Object.values(bundle).find((output) => output.type === "asset" && WEBVIEW_WORKER.test(output.fileName));

				if (worker?.type !== "asset") {
					throw new Error("isolated-webview-frames: no webview service worker in the bundle (its folder is assetFileNames')");
				}

				const source = String(worker.source);
				const anchor = /(return event\.respondWith\(processLocalhostRequest\(event, requestUrl\)\);\s*\})/u;

				if (!anchor.test(source)) {
					throw new Error("isolated-webview-frames: the end of the fetch handler not found in " + worker.fileName);
				}

				worker.source = source.replace(anchor, `$1

	if (requestUrl.origin === sw.origin && event.request.mode === 'navigate') {
		return event.respondWith(fetch(event.request).then((response) => {
			const headers = new Headers(response.headers);
			const safari = /Safari/.test(navigator.userAgent) && !/Chrom/.test(navigator.userAgent);

			headers.set('Cross-Origin-Embedder-Policy', safari ? 'require-corp' : 'credentialless');
			headers.set('Cross-Origin-Opener-Policy', 'same-origin');
			headers.set('Cross-Origin-Resource-Policy', 'same-origin');

			return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
		}));
	}`);
			}
		},
		{
			// TypeScript's server asks the extension host for each file and each path that might be one, and sleeps until it's
			// told: 44,000 times for this repository, over a minute. The page says what it reads through instead, with the
			// server's first message (`typeServerFiles`, architecture/probes.ts); without one, it asks. An asset too, patched
			// as emitted, and fails loudly if upstream's shape changes.
			"name": "type-server-files",
			"generateBundle": function(_options, bundle: Rolldown.OutputBundle) {
				const server = Object.values(bundle).find((output) => output.type === "asset" && /^tsserver\.web-[\w-]+\.js$/u.test(output.fileName));

				if (server?.type !== "asset") {
					throw new Error("type-server-files: no TypeScript server in the bundle");
				}

				const source = String(server.source);
				const anchor = /(new [\w$]+\.ApiClient\([\w$]+\),[\w$]+=)([\w$]+\.vscode\.workspace\.fileSystem)(?=[;,])/u;

				if (!anchor.test(source)) {
					throw new Error("type-server-files: the server's file system not found in " + server.fileName);
				}

				server.source = `addEventListener("message",function(event){globalThis.__files=event.data.files},{once:true});
globalThis.__reads=async function(asked){const files=globalThis.__files;if(files===undefined)return asked;try{return await(await import(files.url)).default(asked,files.data)}catch(error){console.error("[type-server] its files couldn't be read here, so each is asked for:",error);return asked}};
` + source.replace(anchor, "$1$2=await globalThis.__reads($2)");
			}
		},
		{
			// Drop the ~62MB of sourcemaps @codingame ships alongside its prebuilt worker/server resources
			// (htmlServerMain.js.map 23MB, tsserver.web.js.map 15MB, extension/css server maps, …), which vite
			// emits as assets next to the .js. They're debug-only, never loaded at runtime — strip every emitted
			// .map from the bundle so they don't bloat dist/ (and, downstream, docs/). CI ONLY: kept locally for
			// debugging (a local build has sourcemap:true and keeps the copied maps).
			"name": "drop-sourcemaps",
			"generateBundle": function(_options, bundle: Rolldown.OutputBundle) {
				if (!isCI) {
					return;
				}

				// Our own chunks' maps (hidden ones, when asked for) stay.
				const ours = new Set(Object.values(bundle).filter((output) => output.type === "chunk").map((chunk) => `${chunk.fileName}.map`));

				for (const fileName of Object.keys(bundle)) {
					if (fileName.endsWith(".map") && !ours.has(fileName)) {
						delete bundle[fileName];
					}
				}
			}
		}
	],
	"resolve": {
		"dedupe": ["vscode", "monaco-editor", "@codingame/monaco-vscode-api"]
	}
});
