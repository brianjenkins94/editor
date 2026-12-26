import * as path from "node:path";
import { polyfillNodeRolldown } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { createServer } from "vite";
import { hostPlugins, logger, preBuild, root } from "./build";
import { buildComponent, isComponentBuilt, watchComponent } from "./build/component";

// (what's built before it listens takes seconds on a machine, and minutes in the editor, with nothing said: F-133)
logger.info("building the workbench...");

if (!isComponentBuilt()) {
	logger.info("building monaco-vscode-api: it's changed since it was...");
	await buildComponent();
}

const kept = await preBuild(true);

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

if (kept !== undefined) {
	const files = new Set(kept.files.map((file) => path.resolve(file)));
	const { watcher } = server;

	// (as rolldown builds it again once it's watching: the first change here starts that)
	watcher.add(kept.files);
	watcher.on("all", function changed(event, file) {
		if (files.has(path.resolve(file))) {
			watcher.off("all", changed);
			logger.info(`building the workbench: ${path.relative(root, file)} changed...`);
			void kept.build();
		}
	});
	logger.info("the workbench is as it was built: nothing it's made from has changed");
}

watchComponent(server, logger);

await server.listen();

server.printUrls();
