import { isEntry } from "@brianjenkins94/util/env";
import { createFacilitatorConfig } from "@coinbase/x402";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer as X402ResourceServer } from "@x402/hono";
import { Hono } from "hono";

// unusuallygood.dev's gate (packages/api/README.md, *A7 · production*): a browser goes on to the static assets (`_redirects`
// sends it to the editor); anything else is asked for $0.01 over x402 (https://www.x402.org) and goes on only once it
// pays. An experiment: does any scraper pay? Each bot request is one log line, so Workers Logs answers it.

interface Env {
	"ASSETS": Fetcher;
	/** Where a payment goes: the Coinbase account's USDC on Base deposit address. */
	"PAY_TO": string;
	/** A Coinbase Developer Platform API key (secrets): Coinbase's facilitator verifies and settles only with one. */
	"CDP_API_KEY_ID": string;
	"CDP_API_KEY_SECRET": string;
}

const BASE = "eip155:8453";

// Every current browser sends Sec-Fetch-Mode; curl, requests and most scraper libraries don't. A headless browser that
// says so, or a crawler that names itself, is asked anyway.
function isBrowser(request: Request) {
	const userAgent = request.headers.get("User-Agent") ?? "";

	return request.headers.has("Sec-Fetch-Mode") && userAgent.startsWith("Mozilla/") && !/bot|crawl|spider|headless/iu.test(userAgent);
}

let gate: ReturnType<typeof build> | undefined;

// Built on the first request, not at load: the middleware asks the facilitator what it supports as it's made, and a
// Worker can't fetch in global scope. Coinbase's facilitator checks a payment's signature, then puts the transfer on
// chain and pays its gas; the USDC goes from the payer to PAY_TO, never through Coinbase or here.
function build(env: Env) {
	const server = new X402ResourceServer(new HTTPFacilitatorClient(createFacilitatorConfig(env.CDP_API_KEY_ID, env.CDP_API_KEY_SECRET))).register(BASE, new ExactEvmScheme());

	return new Hono<{ "Bindings": Env }>()
		.use(async function(context, next) {
			await next();

			console.log(JSON.stringify({
				"path": context.req.path,
				"userAgent": context.req.header("User-Agent"),
				// v2's header; the middleware takes only it, so a v1 client's X-PAYMENT is a 402 again, but worth knowing about.
				"paid": context.req.header("PAYMENT-SIGNATURE") !== undefined,
				"paidV1": context.req.header("X-PAYMENT") !== undefined,
				"status": context.res.status
			}));
		})
		.use(paymentMiddleware({
			"/*": {
				"accepts": [{ "scheme": "exact", "price": "$0.01", "network": BASE, "payTo": env.PAY_TO }],
				"description": "unusuallygood.dev"
			}
		}, server))
		.all("*", function(context) {
			return context.env.ASSETS.fetch(context.req.raw);
		});
}

function serve(request: Request, env: Env, context: ExecutionContext) {
	// robots.txt is free to everyone: it's what invites a crawler here (public/robots.txt), and the editor's turns it away.
	if (isBrowser(request) || new URL(request.url).pathname === "/robots.txt") {
		return env.ASSETS.fetch(request);
	}

	gate ??= build(env);

	return gate.fetch(request, env, context);
}

export default {
	"fetch": serve
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { generateKeyPairSync } = await import("node:crypto");

	// (a CDP key's secret: an Ed25519 seed and its public half, base64)
	const jwk = generateKeyPairSync("ed25519").privateKey.export({ "format": "jwk" });
	const secret = Buffer.concat([Buffer.from(jwk.d, "base64url"), Buffer.from(jwk.x, "base64url")]).toString("base64");

	// (Coinbase's facilitator, asked what it takes)
	globalThis.fetch = (async () => Response.json({ "kinds": [{ "x402Version": 2, "scheme": "exact", "network": BASE }], "extensions": [], "signers": {} })) as typeof fetch;

	const PAY_TO = "0x0000000000000000000000000000000000000001";

	async function ask(headers: Record<string, string>) {
		const served: string[] = [];
		const env = {
			"ASSETS": {
				"fetch": async function(request: Request) {
					served.push(new URL(request.url).pathname);

					return new Response("the site");
				}
			},
			"PAY_TO": PAY_TO,
			"CDP_API_KEY_ID": "00000000-0000-4000-8000-000000000000",
			"CDP_API_KEY_SECRET": secret
		};
		const response = await serve(new Request("https://unusuallygood.dev/", { "headers": headers }), env as never, { "waitUntil": () => undefined, "passThroughOnException": () => undefined } as never);

		return { "response": response, "served": served };
	}

	// the apex sends a browser on to the editor
	{
		const { served } = await ask({ "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36", "Sec-Fetch-Mode": "navigate" });

		assert.deepEqual(served, ["/"]);
	}

	// and asks anything else for $0.01 over x402 before it answers
	{
		const { response, served } = await ask({ "User-Agent": "curl/8.7.1" });

		assert.equal(response.status, 402);
		assert.deepEqual(served, []);

		const required = JSON.parse(Buffer.from(response.headers.get("PAYMENT-REQUIRED"), "base64").toString());

		// (USDC has six places)
		assert.equal(required.accepts[0].amount, "10000");
	}
}
