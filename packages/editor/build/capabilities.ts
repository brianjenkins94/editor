import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { instrumented } from "./coverage";

const PLUGIN = "node_modules/capabilities-ts-plugin";

// The capabilities extension's TypeScript server plugin (F-61), as files beside its bundle: the package the server
// finds by the name the extension contributes, the plugin as it's written, counted as the rest of the editor is, and
// the engine it imports from beside it, bundled by `bundle`; and the dependency baseline's worker.
export async function capabilitiesFiles(bundle: (file: string, id: string, format?: "es" | "iife") => Promise<string>): Promise<Record<string, string>> {
	const plugin = url.fileURLToPath(new URL("../extensions/capabilities/ts-plugin.js", import.meta.url));
	const code = fs.readFileSync(plugin);

	return {
		[`${PLUGIN}/package.json`]: JSON.stringify({ "name": "capabilities-ts-plugin", "version": "0.0.1", "browser": "index.js" }, null, "\t") + "\n",
		[`${PLUGIN}/index.js`]: await instrumented(code, plugin) ?? code,
		[`${PLUGIN}/capabilities-engine.js`]: await bundle("engine.ts", "capabilities-engine"),
		// (the worker the dependency baseline reads tarballs in, F-62: a classic one, as a web extension starts it)
		"packages.js": await bundle("packages-worker.ts", "packages-worker", "iife")
	};
}
