
const PLUGIN = "node_modules/history-ts-plugin";

// The history extension's TypeScript server plugin (F-67), as files beside its bundle: the package the server finds by
// the name the extension contributes, the plugin, and the engine it imports from beside it, util's ts-analysis, which
// takes the server's own `ts` when it's called: each bundled by `bundle`, and so counted as the rest of the editor is.
export async function historyFiles(bundle: (file: string, id: string) => Promise<string>): Promise<Record<string, string>> {
	return {
		[`${PLUGIN}/package.json`]: JSON.stringify({ "name": "history-ts-plugin", "version": "0.0.1", "browser": "index.js" }, null, "\t") + "\n",
		[`${PLUGIN}/index.js`]: await bundle("ts-plugin.ts", "index"),
		[`${PLUGIN}/history-engine.js`]: await bundle("engine.ts", "history-engine")
	};
}
