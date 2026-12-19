import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import { serve } from "@brianjenkins94/hub";
import { fs } from "@zenfs/core";
import { builtinUrl, helpersUrl, runnerUrl, SPEC_PORT } from ".";
import { compiled } from "../workbench/page-module";
import { SPEC_BUILTINS } from "./builtins";

const PLAYWRIGHT_TEST = /(["'])@playwright\/test\1/gu;

const HELPERS = /(["'])\.\/editor\1/gu;

const BUILTINS = new RegExp(`(["'])node:(${SPEC_BUILTINS.join("|")})\\1`, "gu");

const WORKSPACE = "/workspace/";

// The spec's files are a server of the tab's, on its port: the tab's other ports stay a program's. A file of the
// workspace's counts what it runs, as a page's modules do, so a test's run keeps the spec's own lines (F-42).
export function serveSpecFiles(hub: Hub, tab: string, parent: Logger): () => void {
	return serve(hub, `virtual.request.${tab}.${String(SPEC_PORT)}`, async (args) => {
		const { url } = args as { "url": string };

		using span = parent.span("editor.spec.serve.answer", { "path": url });
		const asked = decodeURIComponent(url.split("?")[0]);
		// (a relative import without its extension, as a spec imports ./api-stand-in, is its .ts file)
		const path = fs.existsSync(asked) || !fs.existsSync(`${asked}.ts`)
			? asked
			: `${asked}.ts`;

		if (!fs.existsSync(path)) {
			span.end({ "status": 404 });

			return {
				"status": 404,
				"statusText": "Not Found",
				"headers": { "content-type": "text/plain" },
				"body": new TextEncoder().encode(`No file at ${path}`)
			};
		}

		const text = fs.readFileSync(path, "utf8");
		const counted = path.startsWith(WORKSPACE)
			? (await compiled(text, path.slice(WORKSPACE.length), "")).code
			: text;
		const source = counted.replaceAll(PLAYWRIGHT_TEST, JSON.stringify(runnerUrl())).replaceAll(HELPERS, JSON.stringify(helpersUrl())).replaceAll(BUILTINS, (_, quote, name: string) => JSON.stringify(builtinUrl(name)));

		span.end({ "status": 200, "bytes": source.length });

		return {
			"status": 200,
			"statusText": "OK",
			"headers": { "content-type": "text/javascript" },
			"body": new TextEncoder().encode(source)
		};
	});
}
