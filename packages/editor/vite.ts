import type { InlineConfig, Plugin, Rolldown } from "vite";
import * as path from "node:path";
import { polyfillNode, polyfillNodeRolldown } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { build } from "vite";

const builtins = ["buffer", "path", "url"];

export const root = import.meta.dirname;

export const componentDist = path.join(root, "../../components/monaco-vscode-api/dist");

const isolated = {
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp"
};

const neverEntry: Plugin = {
	"name": "never-entry",
	"apply": "build",
	"transform": (code) => code.replaceAll("isEntry(import.meta)", "false")
};

export const bundles = {
	"extension": {
		"format": "cjs",
		"plugins": [
			polyfillNode(builtins)
		]
	},
	"worker": { "format": "es", "plugins": [] }
} as const;

export async function extensionBundle(name: string, file: keyof typeof bundles) {
	const [bundle] = await build({
		"configFile": false,
		"logLevel": "warn",
		"plugins": [
			...bundles[file].plugins,
			neverEntry
		],
		"build": {
			"write": false,
			"minify": false,
			"lib": {
				"entry": path.join(root, "extensions", name, file + ".ts"),
				"formats": [bundles[file].format]
			},
			"rolldownOptions": {
				"external": ["vscode"]
			}
		}
	}) as Rolldown.RolldownOutput[];

	return bundle.output[0].code;
}

export const config: InlineConfig = {
	"root": root,
	"base": process.env["BASE"] ?? "/",
	"configFile": false,
	"plugins": [
		polyfillNode(builtins),
		neverEntry,
		{
			"name": "extension-bundles",
			"configureServer": function(server) {
				server.middlewares.use(function(request, response, next) {
					const [, name, file] = /^\/extensions\/([\w-]+)\/(extension|worker)\.js$/u.exec(request.url ?? "") ?? [];

					if (name === undefined) {
						next();
					} else {
						extensionBundle(name, file as keyof typeof bundles).then(function(code) {
							response.setHeaders(new Map(Object.entries({ ...isolated, "content-type": "text/javascript" })));
							response.end(code);
						}, next);
					}
				});
			}
		}
	],
	"optimizeDeps": {
		"rolldownOptions": {
			"plugins": [
				polyfillNodeRolldown(builtins)
			]
		}
	},
	"server": {
		"headers": isolated,
		"fs": {
			"allow": [root, componentDist]
		}
	}
};
