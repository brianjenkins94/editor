import { createRequire } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { instrumented } from "./coverage";

const PLUGIN = "node_modules/capabilities-ts-plugin";

// (rolldown's browser build, as it's published: its entries for a browser, its chunks, its WebAssembly binding and the
// worker that binding starts for its threads)
const ROLLDOWN = /(?:\.browser\.mjs|^[\w-]+-\w{8}\.js|\.wasi-browser\.js|-browser\.mjs|\.wasm)$/u;

// The capabilities extension's TypeScript server plugin (F-61), as files beside its bundle: the package the server
// finds by the name the extension contributes, the plugin as it's written, counted as the rest of the editor is, and
// the engine it imports from beside it, bundled by `bundle`; and the dependency baseline's worker, with rolldown's
// browser build beside it, which it imports to slice a package (D-44).
export async function capabilitiesFiles(bundle: (file: string, id: string, format?: "es" | "iife") => Promise<string>): Promise<Record<string, string | Uint8Array>> {
	const plugin = url.fileURLToPath(new URL("../extensions/capabilities/ts-plugin.js", import.meta.url));
	const code = fs.readFileSync(plugin);
	const rolldown = path.dirname(createRequire(import.meta.url).resolve("@rolldown/browser"));
	const extension = url.fileURLToPath(new URL("../extensions/capabilities/", import.meta.url));

	return {
		[`${PLUGIN}/package.json`]: JSON.stringify({ "name": "capabilities-ts-plugin", "version": "0.0.1", "browser": "index.js" }, null, "\t") + "\n",
		[`${PLUGIN}/index.js`]: await instrumented(code, plugin) ?? code,
		[`${PLUGIN}/capabilities-engine.js`]: await bundle("engine.ts", "capabilities-engine"),
		// (the worker the dependency baseline reads tarballs in, F-62: a classic one, as a web extension starts it)
		"packages.js": await bundle("packages-worker.ts", "packages-worker", "iife"),
		...Object.fromEntries(fs.readdirSync(rolldown).filter((file) => ROLLDOWN.test(file)).map((file) => [
			`rolldown/${file}`,
			fs.readFileSync(path.join(rolldown, file), { "encoding": null })
		])),
		// (the worker rolldown's binding starts for its threads imports @napi-rs/wasm-runtime by name, so it's bundled)
		"rolldown/wasi-worker-browser.mjs": await bundle(path.relative(extension, path.join(rolldown, "wasi-worker-browser.mjs")).replaceAll("\\", "/"), "wasi-worker-browser")
	};
}
