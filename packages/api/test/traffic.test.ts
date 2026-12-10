import type { AddressInfo } from "node:net";
import type { Grants, KeyHolder } from "./helpers";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { base64url, exportJWK, generateKeyPair } from "jose";
import { granted, keyHolder } from "./helpers";
import { apiWorker } from "./worker";

// B4 in workerd: /admin/traffic asks Cloudflare's GraphQL API (here, a stand-in) with the API's own read-only token, and
// answers the admin app in its own shape. Only `traffic:read` may ask; without a token it says so.

const OWNER = 9398474;
const signing = {
	...await exportJWK((await generateKeyPair("ES256", { "extractable": true })).privateKey),
	"alg": "ES256",
	"kid": "test"
};
const secrets = {
	"SIGNING_JWK": JSON.stringify(signing),
	"NONCE_KEY": "nonce key for the tests",
	"TOKEN_KEK": base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
	"AUDIT_KEY": "audit key for the tests",
	"STATE_KEY": base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
	"ANALYTICS_TOKEN": "analytics-token-for-the-tests"
};

// Cloudflare's GraphQL endpoint: what it was asked, and an answer as `cloudflare.next` says.
const cloudflare = { "asked": [] as { "authorization": string; "body": { "query": string; "variables": Record<string, string> } }[], "next": "ok" as "ok" | "refused" };
const group = (count: number, dimensions: Record<string, unknown>): Record<string, unknown> => ({ "count": count, "dimensions": dimensions });
const mock = createServer((request, response) => {
	let body = "";

	request.on("data", (chunk) => {
		body += chunk;
	}).on("end", () => {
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
});

await new Promise<void>((resolve) => {
	mock.listen(0, "127.0.0.1", resolve);
});

const cloudflareOrigin = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
const server = apiWorker({
	"secrets": secrets,
	"vars": { "GITHUB_ORIGIN": "http://127.0.0.1:9", "GITHUB_API": "http://127.0.0.1:9", "CLOUDFLARE_API": cloudflareOrigin }
});
const worker = server.getWorker();
let base: URL;
let env: Grants & { "DB": D1Database };

before(async () => {
	({ "url": base } = await server.listen());
	await worker.applyD1Migrations("DB");
	env = await worker.getEnv() as typeof env;
});

after(async () => {
	await server.close();
	mock.close();
});

const at = (path: string): string => new URL(path, base).href;

type Answer = Awaited<ReturnType<typeof server.fetch>>;

// A browser with a DPoP key of its own.
const browser = async (): Promise<KeyHolder> => keyHolder(server, at);

// Signed in as GitHub user `githubId` for `client`: its tokens.
const signedIn = async (holder: KeyHolder, githubId: number, client: string) => granted(env, holder, { "githubId": githubId, "client": client });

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
