import { polyfillNodeRolldown } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { createServer } from "vite";
import { hostPlugins, logger, root, servedWorkbench } from "./build";
import { buildComponent, isComponentBuilt, watchComponent } from "./build/component";

// (Node's own navigator says it's Node; a program's in the editor is the browser's)
const inEditor = !navigator.userAgent.startsWith("Node.js/");

if (!isComponentBuilt()) {
	logger.info("building monaco-vscode-api: it's changed since it was...");
	await buildComponent();
}

const workbench = servedWorkbench();

const server = await createServer({
	"customLogger": logger,
	"root": root,
	"base": "./",
	"configFile": false,
	"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
	"resolve": { "dedupe": ["preact", "preact/hooks", "preact/jsx-runtime", "@brianjenkins94/hub", "@brianjenkins94/observability", "@awesome.me/webawesome"] },
	"optimizeDeps": { "rolldownOptions": { "plugins": [polyfillNodeRolldown(["fs", "path", "url", "util"])] } },
	"plugins": [workbench.plugin, ...hostPlugins()],
	"server": process.env["PORT"] === undefined ? {} : { "port": Number(process.env["PORT"]), "strictPort": true }
});

// (it's built in seconds on a machine, so before anything's served, and in minutes in the editor, so only once the page
// there has said what the editor it's in was made from: F-133)
if (!inEditor) {
	await workbench.ready();
}

watchComponent(server, logger);

await server.listen();

server.printUrls();
