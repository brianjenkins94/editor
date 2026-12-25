import type { Hub } from "@brianjenkins94/hub";
import type { RunInfo } from "../shared/runs";
import { requestOnce, serving } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

const LOCALHOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/u;
// (statuses whose Response can't have a body)
const NO_BODY = new Set([101, 204, 205, 304]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MOST_REDIRECTS = 20;
// (what's meant for one site isn't another's to have, as Node's fetch leaves it out)
const OWN_TO_A_SITE = ["authorization", "cookie", "host", "proxy-authorization"];
const STARTING_MS = 60_000;

interface Answer { "status": number; "statusText"?: string; "headers": Record<string, string>; "cookies"?: string[]; "body"?: Uint8Array<ArrayBuffer> }

// Whether a server started in the background (a line's &) may be yet to listen: one that has begun and serves nothing.
async function startsServer(hub: Hub): Promise<boolean> {
	const runs = await requestOnce(hub, "runs.list", undefined, { "timeoutMs": 5000 }).catch(() => []) as RunInfo[];

	return runs.some(({ state, origin, served, startedAt }) => state === "running" && "background" in origin && served !== true && Date.now() - startedAt < STARTING_MS);
}

// A fetch that a server another run in this tab has at localhost answers, as a preview's page reaches it (D-29), and that
// gives the rest to `elsewhere`, or to `early` where a server that's starting may be what it's for.
export function tabLoopback(hub: Hub, tabbed: Promise<string | undefined>, elsewhere: typeof fetch, early = elsewhere): typeof fetch {
	return async function(input, init) {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const tab = LOCALHOST.test(url.hostname)
			? await tabbed
			: undefined;
		const route = `virtual.request.${tab}.${url.port === ""
			? "80"
			: url.port}`;

		if (tab === undefined) {
			return elsewhere(request);
		}

		if (!serving(hub, route)) {
			const starting = await startsServer(hub);

			// (it may have begun to serve as that was asked)
			if (!serving(hub, route)) {
				return (starting ? early : elsewhere)(request);
			}
		}

		const { status, statusText, headers, cookies = [], body } = await requestOnce(hub, route, {
			"method": request.method,
			"url": url.pathname + url.search,
			"headers": { "host": url.host, ...Object.fromEntries(request.headers) },
			...request.body === null
				? {}
				: { "body": new Uint8Array(await request.arrayBuffer()) }
		}, { "timeoutMs": Infinity, "signal": request.signal }) as Answer;

		return new Response(NO_BODY.has(status) || request.method === "HEAD"
			? null
			: body, {
			"status": status,
			"statusText": statusText,
			"headers": [
				...Object.entries(headers).filter(([name]) => cookies.length === 0 || name.toLowerCase() !== "set-cookie"),
				...cookies.map((cookie): [string, string] => ["set-cookie", cookie])
			]
		});
	};
}

// A redirect a server here answers with, followed as the browser's own fetch follows one, unless it's asked not to.
export function followingRedirects(asked: typeof fetch): typeof fetch {
	return async function(input, init) {
		let request = new Request(input, init);

		for (let followed = 0; ; followed += 1) {
			const again = request.clone();
			const response = await asked(request);
			const location = response.headers.get("location");

			if (!REDIRECTS.has(response.status) || location === null || again.redirect === "manual") {
				return response;
			}

			if (again.redirect === "error") {
				throw new TypeError("fetch failed", { "cause": new Error("unexpected redirect") });
			}

			if (followed === MOST_REDIRECTS) {
				throw new TypeError("fetch failed", { "cause": new Error("redirect count exceeded") });
			}

			const url = new URL(location, again.url);
			const headers = new Headers(again.headers);

			if (url.origin !== new URL(again.url).origin) {
				for (const name of OWN_TO_A_SITE) {
					headers.delete(name);
				}
			}

			request = response.status === 303 || (response.status < 303 && again.method === "POST")
				? new Request(url, { "headers": headers, "signal": again.signal })
				: new Request(new Request(url, again), { "headers": headers });
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, serve } = await import("@brianjenkins94/hub");
	const hub = createHub({ "id": "test" });
	const outside: string[] = [];

	serve(hub, "virtual.request.tab-1.4321", (asked) => {
		const { method, url, headers, body } = asked as { "method": string; "url": string; "headers": Record<string, string>; "body"?: Uint8Array };

		return url === "/old"
			? { "status": 302, "headers": { "location": "/new?from=old" } }
			: { "status": 200, "headers": {}, "body": new TextEncoder().encode(`${method} ${url} ${headers["host"]} ${new TextDecoder().decode(body)}`) };
	});

	const asks = followingRedirects(tabLoopback(hub, Promise.resolve("tab-1"), async function(input) {
		outside.push((input as Request).url);

		return Promise.resolve(new Response("outside"));
	}, async () => Promise.resolve(new Response("early"))));
	const text = async (...given: Parameters<typeof fetch>) => (await asks(...given)).text();

	assert.equal(await text("http://localhost:4321/a?b=1", { "method": "POST", "body": "said" }), "POST /a?b=1 localhost:4321 said");
	assert.equal(await text("http://127.0.0.1:4321/old"), "GET /new?from=old 127.0.0.1:4321 ");
	await assert.rejects(async () => asks("http://localhost:4321/old", { "redirect": "error" }), { "message": "fetch failed" });
	assert.equal((await asks("http://localhost:4321/old", { "redirect": "manual" })).headers.get("location"), "/new?from=old");
	assert.equal(await text("http://localhost:4322/"), "outside");
	assert.equal(await text("https://example.com:4321/"), "outside");
	assert.deepEqual(outside, ["http://localhost:4322/", "https://example.com:4321/"]);

	// A port no one serves is early while a server started in the background serves nothing yet, and outside once it does.
	const background: RunInfo = { "id": "1", "title": "node serve.mjs", "kind": "task", "cwd": "/", "origin": { "terminal": 1, "background": true }, "state": "running", "startedAt": Date.now() };

	serve(hub, "runs.list", () => [background]);
	assert.equal(await text("http://localhost:4322/"), "early");
	background.served = true;
	assert.equal(await text("http://localhost:4322/"), "outside");
}
