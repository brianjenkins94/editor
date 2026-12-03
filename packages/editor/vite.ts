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

export async function extensionBundle(name: string) {
	const [bundle] = await build({
		"configFile": false,
		"logLevel": "warn",
		"plugins": [
			polyfillNode(builtins),
			neverEntry
		],
		"build": {
			"write": false,
			"minify": false,
			"lib": {
				"entry": path.join(root, "extensions", name, "extension.ts"),
				"formats": ["cjs"]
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
					const name = /^\/extensions\/([\w-]+)\/extension\.js$/u.exec(request.url ?? "")?.[1];

					if (name === undefined) {
						next();
					} else {
						extensionBundle(name).then(function(code) {
							response.setHeader("content-type", "text/javascript");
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
