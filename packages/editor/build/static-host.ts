import type { Logger, Plugin } from "vite";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import { inlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";
import { polyfillNode } from "@brianjenkins94/util/vite/plugins/polyfillNode";
import { RUN_HOST, RUN_HOST_ISOLATION } from "./vite";

export async function buildServiceWorker(root: string, logger: Logger): Promise<void> {
	const { buildPackage } = await import("@brianjenkins94/util/vite/build");

	await buildPackage(root, {
		"customLogger": logger,
		"base": "./",
		// As dev serves it (hostPlugins): a module service worker can't hold an inline test's top-level `await`, and has no `process`.
		"plugins": [
			inlineTests(),
			polyfillNode(["fs", "path", "url", "util", "buffer"])
		],
		"build": {
			"outDir": "../../docs",
			"emptyOutDir": false,
			"rollupOptions": {
				"preserveEntrySignatures": "strict",
				"input": {
					"coi-serviceworker": url.fileURLToPath(new URL("../coi-serviceworker.ts", import.meta.url))
				},
				"output": { "codeSplitting": false }
			}
		}
	});
}

// A repository's address, `<owner>/<repo>` under the site's root (shell/address.ts), is answered with 404.html, whose
// relative paths resolve from `<owner>/`, so they start a folder up.
function fromRepoAddress(html: string): string {
	return html.replaceAll(/(\s(?:src|href)=")(?:\.\/)?(?![a-z][\w+.-]*:|\/|#)/giu, "$1../");
}

export function staticHostPlugin(): Plugin {
	return {
		"name": "static-host",
		"enforce": "post",
		"generateBundle": function(_options, bundle) {
			const index = bundle["index.html"];

			if (index?.type === "asset") {
				this.emitFile({
					"type": "asset",
					"fileName": "404.html",
					"source": fromRepoAddress(String(index.source))
				});
			}

			this.emitFile({
				"type": "asset",
				"fileName": "_headers",
				"source": [
					"/*",
					"  Cross-Origin-Opener-Policy: same-origin",
					"  Cross-Origin-Embedder-Policy: credentialless",
					"  Content-Security-Policy: frame-ancestors 'self'",
					"  X-Content-Type-Options: nosniff",
					`/__vscode__/${RUN_HOST}`,
					`  Document-Isolation-Policy: ${RUN_HOST_ISOLATION}`,
					""
				].join("\n")
			});
			this.emitFile({
				"type": "asset",
				"fileName": "_redirects",
				"source": ["/ /index.html 200", ""].join("\n")
			});
			this.emitFile({ "type": "asset", "fileName": ".assetsignore", "source": "packages/\ncomponents/\n*.map\n" });
			this.emitFile({ "type": "asset", "fileName": "robots.txt", "source": "User-agent: *\nDisallow: /\n" });
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// the page at a repository's address finds the site's files, and what isn't the site's is left as it is
	assert.equal(
		fromRepoAddress(" src=\"./index.js\" href=\"__vscode__/main.js\" href=\"https://example.com/a.css\" href=\"#top\" src=\"/root.png\""),
		" src=\"../index.js\" href=\"../__vscode__/main.js\" href=\"https://example.com/a.css\" href=\"#top\" src=\"/root.png\""
	);
}
