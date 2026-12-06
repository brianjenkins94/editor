import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import { serve } from "@brianjenkins94/hub";
import { fs } from "@zenfs/core";
import { builtinUrl, helpersUrl, runnerUrl, SPEC_PORT } from ".";
import { SPEC_BUILTINS } from "./builtins";

const PLAYWRIGHT_TEST = /(["'])@playwright\/test\1/gu;

const HELPERS = /(["'])\.\/editor\.mjs\1/gu;

const BUILTINS = new RegExp(`(["'])node:(${SPEC_BUILTINS.join("|")})\\1`, "gu");

// The spec's files are a server of the tab's, on its port: the tab's other ports stay a program's.
export function serveSpecFiles(hub: Hub, tab: string, parent: Logger): () => void {
	return serve(hub, `virtual.request.${tab}.${String(SPEC_PORT)}`, (args) => {
		const { url } = args as { "url": string };

		using span = parent.span("editor.spec.serve.answer", { "path": url });
		const path = decodeURIComponent(url.split("?")[0]);

		if (!fs.existsSync(path)) {
			span.end({ "status": 404 });

			return {
				"status": 404,
				"statusText": "Not Found",
				"headers": { "content-type": "text/plain" },
				"body": new TextEncoder().encode(`No file at ${path}`)
			};
		}

		const source = fs.readFileSync(path, "utf8").replaceAll(PLAYWRIGHT_TEST, JSON.stringify(runnerUrl())).replaceAll(HELPERS, JSON.stringify(helpersUrl())).replaceAll(BUILTINS, (_, quote, name: string) => JSON.stringify(builtinUrl(name)));

		span.end({ "status": 200, "bytes": source.length });

		return {
			"status": 200,
			"statusText": "OK",
			"headers": { "content-type": "text/javascript" },
			"body": new TextEncoder().encode(source)
		};
	});
}
