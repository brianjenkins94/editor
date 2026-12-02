import type { Rolldown } from "vite";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { polyfillNode, polyfillNodeRolldown } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { build, createServer } from "vite";

const builtins = ["path", "url"];

async function extensionBundle(name: string) {
	const [bundle] = await build({
		"configFile": false,
		"logLevel": "warn",
		"plugins": [
			polyfillNode(builtins),
			{
				"name": "never-entry",
				"transform": (code) => code.replaceAll("isEntry(import.meta)", "false")
			}
		],
		"build": {
			"write": false,
			"minify": false,
			"lib": {
				"entry": path.join(import.meta.dirname, "extensions", name, "extension.ts"),
				"formats": ["cjs"]
			},
			"rolldownOptions": {
				"external": ["vscode"]
			}
		}
	}) as Rolldown.RolldownOutput[];

	return bundle.output[0].code;
}

const server = await createServer({
	"root": import.meta.dirname,
	"configFile": false,
	"plugins": [
		polyfillNode(builtins),
		{
			"name": "workbench-page",
			"configureServer": function(server) {
				server.middlewares.use("/__vscode__/host.html", async function(request, response) {
					response.setHeader("content-type", "text/html");
					response.end(await server.transformIndexHtml(request.originalUrl ?? "", fs.readFileSync(path.join(import.meta.dirname, "index.html"))));
				});
			}
		},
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
		"fs": {
			"allow": [
				import.meta.dirname,
				path.join(import.meta.dirname, "../../components/monaco-vscode-api/dist")
			]
		},
		...process.env["PORT"] === undefined
			? {}
			: {
					"port": Number(process.env["PORT"]),
					"strictPort": true
				}
	}
});

await server.listen();

server.printUrls();
