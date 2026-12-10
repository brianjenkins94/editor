import { isEntry } from "@brianjenkins94/util/env";
import tarballs from "./tarballs";

// editor.unusuallygood.dev's Worker, run for a .tgz and for an address no file answers (editor.jsonc). A repository's
// address, `/<owner>/<repo>` (packages/editor/shell/address.ts), loaded as a page, is the editor's page: 404.html, built
// for that depth, answered 200. Everything else is a package's address (src/tarballs.ts) or not found.

const REPO = /^\/[\w.-]+\/[\w.-]+$/u;

const worker = {
	"fetch": async function(request: Request, env: Parameters<typeof tarballs.fetch>[1], context: ExecutionContext): Promise<Response> {
		if (request.headers.get("Sec-Fetch-Mode") === "navigate" && REPO.test(new URL(request.url).pathname)) {
			const page = await env.ASSETS.fetch(new URL("/404.html", request.url));

			return new Response(page.body, { "status": page.ok ? 200 : page.status, "headers": page.headers });
		}

		return tarballs.fetch(request, env, context);
	}
};

export default worker;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const ASSETS = { "fetch": async (url: URL) => Promise.resolve(new Response(url.pathname === "/404.html" ? "the editor's page" : "not found", { "status": url.pathname === "/404.html" ? 200 : 404 })) } as unknown as Fetcher;

	// a repository's address is the editor's page, with 200
	{
		const answer = await worker.fetch(new Request("https://editor.unusuallygood.dev/octo/hello", { "headers": { "Sec-Fetch-Mode": "navigate" } }), { "ASSETS": ASSETS }, undefined);

		assert.equal(answer.status, 200);
		assert.equal(await answer.text(), "the editor's page");
	}
}
