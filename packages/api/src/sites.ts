import type { Context } from "hono";
import type { AppEnv } from "./env";
import { audit, finish, origin } from "./audit";
import { keyed } from "./behavior";
import { counting } from "./proxy";
import { isSite } from "./site-address";

// Any site, for a program a signed-in person runs in the editor (F-79): what a browser won't let a page read, asked for
// from here. The request comes whole, in X-Request and the body, and is sent with that and nothing of the browser's or the
// sign-in's. The answer is always a 200 whose X-Response says what the site's was, so a refusal of ours is never taken for
// the site's. A redirect is answered as it is, never followed: where it leads is asked for as its own request, which the
// run decides (D-31) and this checks.

interface Asked { "url": string; "method": string; "headers": [string, string][] }

// (what a connection sets for itself, and what Cloudflare says of who's asking)
const OURS = /^(?:accept-encoding|connection|content-length|expect|host|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|cf-.*|x-forwarded-.*|x-real-ip)$/u;
// (the body streams decoded, so what described it as it was encoded is no longer true of it)
const ENCODED = new Set(["content-encoding", "content-length", "transfer-encoding"]);

function read(header: string | undefined): Asked | undefined {
	try {
		const { url, method, headers } = JSON.parse(decodeURIComponent(header ?? "")) as Asked;

		return { "url": new URL(url).href, "method": method.toUpperCase(), "headers": [...new Headers(headers)] };
	} catch {
		return undefined;
	}
}

export async function sites(context: Context<AppEnv>): Promise<Response> {
	const asked = read(context.req.header("x-request"));

	if (asked === undefined) {
		return context.json({ "error": "invalid_request" }, 400);
	}

	const url = new URL(asked.url);
	const who = { "userId": context.get("user"), "grantId": context.get("grant") };
	const detail = `POST /fetch #${await keyed(context.env, "values", url.host)}`;

	if (url.origin !== context.env.SITE && !isSite(url, new URL(context.req.url).hostname)) {
		context.get("span").info("fetch refused", { "reason": "not a site" });

		return context.json({ "error": "not_a_site" }, 403);
	}

	const headers = new Headers(asked.headers.filter(([name]) => !OURS.test(name)));

	if (!headers.has("user-agent")) {
		headers.set("user-agent", "node");
	}

	let answer: Response;

	try {
		answer = await fetch(url, {
			"method": asked.method,
			"redirect": "manual",
			"headers": headers,
			...asked.method === "GET" || asked.method === "HEAD" ? {} : { "body": context.req.raw.body }
		});
	} catch (error) {
		context.get("span").info("fetch failed", { "error": (error as Error).name });
		await audit(context.env, "proxy_call", who, await origin(context), { "reason": "site unreachable", "detail": detail });

		return context.json({ "error": "unreachable", "reason": (error as Error).message }, 502);
	}

	const row = await audit(context.env, "proxy_call", who, await origin(context), { "reason": `site ${answer.status}`, "detail": detail });
	const said = {
		"status": answer.status,
		"statusText": answer.statusText,
		"headers": [
			...[...answer.headers].filter(([name]) => name !== "set-cookie" && !(ENCODED.has(name) && answer.headers.has("content-encoding"))),
			...answer.headers.getSetCookie().map((cookie) => ["set-cookie", cookie])
		]
	};

	return new Response(counting(answer.body, async (bytes) => {
		await finish(context.env, row, `site ${answer.status}, ${bytes} bytes`);
	}), {
		"headers": { "content-type": "application/octet-stream", "cache-control": "no-store", "x-response": encodeURIComponent(JSON.stringify(said)) }
	});
}
