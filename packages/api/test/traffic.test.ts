import type { KeyHolder } from "./helpers";
import assert from "node:assert/strict";
import { test } from "node:test";
import { granted, keyHolder, NOWHERE, standIn, testApi } from "./helpers";

// B4 in workerd: /admin/traffic asks Cloudflare's GraphQL API (here, a stand-in) with the API's own read-only token, and
// answers the admin app in its own shape. Only `traffic:read` may ask; without a token it says so.

const OWNER = 9398474;

// Cloudflare's GraphQL endpoint: what it was asked, and an answer as `cloudflare.next` says.
const cloudflare = { "asked": [] as { "authorization": string; "body": { "query": string; "variables": Record<string, string> } }[], "next": "ok" as "ok" | "refused" };
const group = (count: number, dimensions: Record<string, unknown>): Record<string, unknown> => ({ "count": count, "dimensions": dimensions });
const cloudflareOrigin = await standIn(function(request, response, body) {
	cloudflare.asked.push({
		"authorization": request.headers.authorization ?? "",
		"body": JSON.parse(body)
	});
	response.setHeader("content-type", "application/json");
	response.end(JSON.stringify(cloudflare.next === "refused"
		? {
				"data": null,
				"errors": [
					{ "message": "not authorized for that account" }
				]
			}
		: {
				"data": {
					"viewer": {
						"zones": [
							{
								"byHost": [
									group(120, { "clientRequestHTTPHost": "editor.unusuallygood.dev", "edgeResponseStatus": 200 }),
									group(7, { "clientRequestHTTPHost": "api.unusuallygood.dev", "edgeResponseStatus": 404 })
								],
								"paths": [
									group(50, { "clientRequestHTTPHost": "editor.unusuallygood.dev", "clientRequestPath": "/", "edgeResponseStatus": 200 })
								],
								"agents": [
									group(30, { "userAgent": "Mozilla/5.0" })
								],
								"countries": [
									group(90, { "clientCountryName": "US" })
								],
								"hours": [
									group(12, { "datetimeHour": "2026-10-17T15:00:00Z", "clientRequestHTTPHost": "editor.unusuallygood.dev" })
								]
							}
						],
						"accounts": [
							{
								"workers": [
									{
										"sum": { "requests": 504, "errors": 0, "subrequests": 33 },
										"quantiles": { "cpuTimeP50": 1602, "cpuTimeP99": 12948 },
										"dimensions": { "scriptName": "editor-api" }
									}
								]
							}
						]
					}
				}
			}));
});
const api = await testApi({
	"secrets": { "ANALYTICS_TOKEN": "analytics-token-for-the-tests" },
	"vars": { "GITHUB_ORIGIN": NOWHERE, "GITHUB_API": NOWHERE, "CLOUDFLARE_API": cloudflareOrigin }
});
const { server } = api;

const at = (path: string): string => new URL(path, api.base).href;

type Answer = Awaited<ReturnType<typeof server.fetch>>;

// A browser with a DPoP key of its own.
const browser = async (): Promise<KeyHolder> => keyHolder(server, at);

// Signed in as GitHub user `githubId` for `client`: its tokens.
const signedIn = async (holder: KeyHolder, githubId: number, client: string) => granted(api.env, holder, { "githubId": githubId, "client": client });

const someone = (): number => 1_000_000 + Math.floor(Math.random() * 1e9);

test("only traffic:read may ask: anyone else gets a 403, and Cloudflare isn't asked", async () => {
	const holder = await browser();
	const { accessToken } = await signedIn(holder, someone(), "admin");
	const asked = cloudflare.asked.length;

	assert.equal((await holder.send("GET", "/admin/traffic", { "accessToken": accessToken })).status, 403);
	assert.equal(cloudflare.asked.length, asked);
});

test("the owner gets Cloudflare's analytics in the app's shape, asked with the API's token for the zone and account", async () => {
	const holder = await browser();
	const { accessToken } = await signedIn(holder, OWNER, "admin");

	cloudflare.next = "ok";

	const response = await holder.send("GET", "/admin/traffic", { "accessToken": accessToken });
	const traffic = await response.json() as Record<string, unknown> & { "window": { "name": string; "since": string; "until": string } };
	const asked = cloudflare.asked.at(-1);

	assert.equal(response.status, 200);
	assert.equal(asked.authorization, "Bearer analytics-token-for-the-tests");
	assert.deepEqual([asked.body.variables["zone"], asked.body.variables["account"]], ["54d20cd60d5353f2080a1c8aec6def0d", "3ade13ae64e29b20e6b7c61f9ae7b714"]);
	assert.equal(traffic.window.name, "24h");
	assert.ok(Date.parse(traffic.window.until) - Date.parse(traffic.window.since) > 23 * 3_600_000);
	assert.deepEqual(traffic["byHost"], [
		{ "host": "editor.unusuallygood.dev", "status": 200, "requests": 120 },
		{ "host": "api.unusuallygood.dev", "status": 404, "requests": 7 }
	]);
	assert.deepEqual(traffic["workers"], [
		{
			"script": "editor-api",
			"requests": 504,
			"errors": 0,
			"subrequests": 33,
			"cpuP50": 1602,
			"cpuP99": 12948
		}
	]);
	assert.equal(JSON.stringify(traffic).includes("analytics-token"), false, "the token never reaches the browser");
});

test("?window=1h asks about the last hour", async () => {
	const holder = await browser();
	const { accessToken } = await signedIn(holder, OWNER, "admin");
	const traffic = await (await holder.send("GET", "/admin/traffic?window=1h", { "accessToken": accessToken })).json() as { "window": { "name": string; "since": string; "until": string } };

	assert.equal(traffic.window.name, "1h");
	assert.equal(Date.parse(traffic.window.until) - Date.parse(traffic.window.since), 3_600_000);
});

test("a refusal from Cloudflare is a 502 with Cloudflare's own message", async () => {
	const holder = await browser();
	const { accessToken } = await signedIn(holder, OWNER, "admin");

	cloudflare.next = "refused";

	const response = await holder.send("GET", "/admin/traffic", { "accessToken": accessToken });

	assert.equal(response.status, 502);
	assert.deepEqual(await response.json(), { "error": "analytics", "message": "not authorized for that account" });
	cloudflare.next = "ok";
});
