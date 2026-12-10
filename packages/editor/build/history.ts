import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { instrumented } from "./coverage";

const PLUGIN = "node_modules/history-ts-plugin";

// The history extension's TypeScript server plugin (F-67), as files beside its bundle: the package the server finds by
// the name the extension contributes, the plugin as it's written, counted as the rest of the editor is, and the engine
// it imports from beside it, util's ts-analysis bundled by `bundle`, which takes the server's own `ts` when it's called.
export async function historyFiles(bundle: (file: string, id: string) => Promise<string>): Promise<Record<string, string>> {
	const plugin = url.fileURLToPath(new URL("../extensions/history/ts-plugin.js", import.meta.url));
	const code = fs.readFileSync(plugin);

	return {
		[`${PLUGIN}/package.json`]: JSON.stringify({ "name": "history-ts-plugin", "version": "0.0.1", "browser": "index.js" }, null, "\t") + "\n",
		[`${PLUGIN}/index.js`]: await instrumented(code, plugin) ?? code,
		[`${PLUGIN}/history-engine.js`]: await bundle("engine.ts", "history-engine")
	};
}
