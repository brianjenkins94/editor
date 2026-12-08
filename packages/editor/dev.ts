import { polyfillNodeRolldown } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { createServer } from "vite";
import { hostPlugins, logger, preBuild, root } from "./build";

await preBuild(true);

const server = await createServer({
	"customLogger": logger,
	"root": root,
	"base": "./",
	"configFile": false,
	"esbuild": { "jsx": "automatic", "jsxImportSource": "preact" },
	"resolve": { "dedupe": ["preact", "preact/hooks", "preact/jsx-runtime", "@brianjenkins94/hub", "@brianjenkins94/observability", "@awesome.me/webawesome"] },
	"optimizeDeps": { "rolldownOptions": { "plugins": [polyfillNodeRolldown(["fs", "path", "url", "util"])] } },
	"plugins": hostPlugins(),
	"server": process.env["PORT"] === undefined ? {} : { "port": Number(process.env["PORT"]), "strictPort": true }
});

await server.listen();

server.printUrls();
