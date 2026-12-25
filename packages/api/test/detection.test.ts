import type { KeyHolder } from "./helpers";
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyed } from "../src/behavior";
import { granted, keyHolder, standIn, testApi } from "./helpers";

// Detecting abuse (README.md, "Hardening"): the rate limits, the alert someone gets at once when a sign-in is used the
// way only a thief or a script would use it (deduplicated, and never quoting a secret), and every proxied write recorded.

// GitHub and the alert webhook, both: alerts kept, GitHub answering whatever it's asked.
const alerts: { "headers": Record<string, unknown>; "body": string }[] = [];
const origin = await standIn(function(request, response, body) {
	if (request.url === "/alerts") {
		alerts.push({ "headers": request.headers, "body": body });
	}

	response.setHeader("content-type", "application/json");
	// A slow answer, so requests to it overlap.
	setTimeout(() => response.end("{\"ok\":true}"), request.url?.includes("/slow") === true
		? 300
		: 0);
});
const api = await testApi({
	"secrets": { "ALERT_WEBHOOK": `${origin}/alerts` },
	"vars": { "GITHUB_ORIGIN": origin, "GITHUB_API": origin }
});
const { server, worker, secrets } = api;

const at = (path: string): string => new URL(path, api.base).href;

type Answer = Awaited<ReturnType<typeof server.fetch>>;

function from(ip: string, init: { "method"?: string; "headers"?: Record<string, string>; "body"?: string; "redirect"?: "manual" } = {}): Parameters<typeof server.fetch>[1] {
	return {
		...init,
		"headers": { "cf-connecting-ip": ip, ...init.headers }
	};
}

/// A DPoP key, and requests signed with it.
const key = async (): Promise<KeyHolder> => keyHolder(server, at);

// A sign-in (as GitHub's callback starts one) redeemed by `holder`: its tokens and grant.
async function signedIn(holder: KeyHolder) {
	return granted(api.env, holder, {
		"githubId": Math.floor(Math.random() * 1e9)
	});
}

// The status of a call through the proxy, once its answer has streamed: its in-flight slot is back only then.
async function proxied(holder: KeyHolder, accessToken: string, path: string): Promise<number> {
	const answer = await holder.send("GET", path, { "accessToken": accessToken });

	await answer.arrayBuffer();

	return answer.status;
}

async function rows(event: string): Promise<{ "reason": string | null; "detail": string | null; "trace_id": string | null; "ip_hash": string | null }[]> {
	return (await api.env.DB.prepare("SELECT reason, detail, trace_id, ip_hash FROM audit WHERE event = ? ORDER BY id").bind(event).all<{ "reason": string | null; "detail": string | null; "trace_id": string | null; "ip_hash": string | null }>()).results;
}

test("sign-in is limited per IP: 20 a minute, then a 429 that's recorded — and another IP is unaffected", async () => {
	const start = `${at("/auth/github/start")}?client_id=editor`;

	// Until the first 429: the binding counts in one-minute windows, so crossing into the next minute delays it.
	let allowed = 0;
	let limited = await server.fetch(start, from("203.0.113.20", { "redirect": "manual" }));

	while (limited.status === 400 && allowed < 40) {
		allowed += 1;
		limited = await server.fetch(start, from("203.0.113.20", { "redirect": "manual" }));
	}

	assert.ok(allowed >= 20, `refused after only ${allowed}`);

	assert.equal(limited.status, 429);
	assert.equal(limited.headers.get("retry-after"), "60");
	assert.equal((await server.fetch(start, from("203.0.113.21", { "redirect": "manual" }))).status, 400, "another IP");

	const [recorded] = await rows("rate_limited");

	assert.equal(recorded?.reason, "SIGN_IN_BY_IP");
	assert.equal(recorded?.detail, "GET /auth/github/start");
	assert.match(recorded?.ip_hash ?? "", /^[\w-]{22}$/u);
	assert.match(recorded?.trace_id ?? "", /^[0-9a-f]{32}$/u);
});

test("the token endpoint is limited per grant, whatever IPs the requests come from", async () => {
	const grant = `${api.env.GRANTS.newUniqueId().toString()}.secret`;
	const statuses: number[] = [];

	// Until the first 429 (a minute boundary can delay it), each request from another IP.
	while (!statuses.includes(429) && statuses.length < 21) {
		statuses.push((await server.fetch(at("/token"), from(`203.0.113.${100 + statuses.length}`, {
			"method": "POST",
			"headers": { "content-type": "application/x-www-form-urlencoded" },
			"body": new URLSearchParams({ "grant_type": "refresh_token", "refresh_token": grant, "client_id": "editor" }).toString()
		}))).status);
	}

	assert.equal(statuses.at(-1), 429);
	assert.ok(statuses.length >= 11, `refused after only ${statuses.length - 1}`);
	assert.equal((await rows("rate_limited")).some((row) => row.reason === "TOKEN_BY_GRANT"), true);
});

test("a stolen access token, used with another key, alerts at once — once a minute, and without the token", async () => {
	const owner = await key();
	const { accessToken, grantId } = await signedIn(owner);
	const thief = await key();
	const before = alerts.length;
	const left = 60_000 - (Date.now() % 60_000);

	// Both in one minute: the binding's windows are the clock's, so a use in the next one alerts again.
	if (left < 5000) {
		await new Promise((resolve) => {
			setTimeout(resolve, left + 100);
		});
	}

	assert.equal((await thief.send("GET", "/me", { "accessToken": accessToken })).status, 401);
	assert.equal((await thief.send("GET", "/me", { "accessToken": accessToken })).status, 401);

	const sent = alerts.slice(before);

	assert.equal(sent.length, 1, "the second, within the minute, is in the audit log but not another alert");
	assert.match(sent[0]?.body ?? "", /^\[editor-api local\] auth_refused: key is not the one bound\nGET \/me\n/u);
	assert.match(sent[0]?.body ?? "", new RegExp(`grant ${grantId.slice(0, 12)}…`, "u"));
	assert.match(sent[0]?.body ?? "", /\ntrace [0-9a-f]{32}$/u);
	assert.equal(sent[0]?.body.includes(accessToken), false);
	assert.equal(sent[0]?.headers["priority"], "high");
	assert.equal((await rows("auth_refused")).filter((row) => row.reason === "key is not the one bound").length, 2, "both recorded");

	// The owner is unaffected.
	assert.equal((await owner.send("GET", "/me", { "accessToken": accessToken })).status, 200);
});

test("a stolen refresh token, used with another key, alerts too", async () => {
	const owner = await key();
	const { refreshToken } = await signedIn(owner);
	const before = alerts.length;

	assert.equal((await (await key()).send("POST", "/token", {
		"form": { "grant_type": "refresh_token", "refresh_token": refreshToken, "client_id": "editor" }
	})).status, 400);
	assert.match(alerts.slice(before)[0]?.body ?? "", /^\[editor-api local\] token_rejected: another key/u);
});

test("every call through the proxy is recorded — reads and writes, as templates with their values hashed, with GitHub's answer and the bytes it carried back", async () => {
	const holder = await key();
	const { accessToken, grantId } = await signedIn(holder);

	await (await holder.send("POST", "/github/api/repos/octo/hello/pages", { "accessToken": accessToken, "body": "{}" })).text();
	await (await holder.send("GET", "/github/api/repos/octo/hello/git/trees/main?recursive=1", { "accessToken": accessToken })).text();
	await (await holder.send("GET", "/github/git/octo/hello.git/info/refs?service=git-upload-pack", { "accessToken": accessToken })).text();

	const calls = (await api.env.DB.prepare("SELECT detail, reason FROM audit WHERE grant_id = ? AND event = 'proxy_call' ORDER BY id").bind(grantId).all<{ "detail": string; "reason": string }>()).results;

	// "Was it octo/hello?" is answered by hashing it the same way; the log itself doesn't say (README.md, "Behavior").
	const hashed = async (values: string): Promise<string> => keyed({ "AUDIT_KEY": secrets.AUDIT_KEY } as Parameters<typeof keyed>[0], "values", values);
	const repo = `repo#${await hashed("octo/hello")}`;

	assert.deepEqual(calls, [
		{ "detail": `POST /repos/:owner/:repo/pages ${repo}`, "reason": "GitHub 200, 11 bytes" },
		{ "detail": `GET /repos/:owner/:repo/git/trees/:ref?recursive ${repo} #${await hashed("main\n?recursive=1")}`, "reason": "GitHub 200, 11 bytes" },
		{ "detail": `GET /:owner/:repo.git/info/refs?service ${repo} #${await hashed("?service=git-upload-pack")}`, "reason": "GitHub 200, 11 bytes" }
	]);
	assert.equal(JSON.stringify(calls).includes("octo"), false, "no repository's name in the log");
});

test("the proxy is limited per user: 300 a minute", async () => {
	const holder = await key();
	const { accessToken } = await signedIn(holder);
	let succeeded = 0;
	let limited = false;

	// Until the first 429, in batches within the in-flight cap (another test). The binding counts in one-minute windows,
	// so a run that crosses into the next minute (CI is slow) starts a fresh count: the 429 can come as late as twice the
	// limit, but it comes.
	while (!limited && succeeded <= 600) {
		const statuses = await Promise.all(Array.from({ "length": 8 }, async () => proxied(holder, accessToken, "/github/api/user")));

		succeeded += statuses.filter((status) => status === 200).length;
		limited = statuses.includes(429);
	}

	assert.equal(limited, true, `${succeeded} went through and none was refused`);
	assert.ok(succeeded >= 300, `refused after only ${succeeded}`);
});

test("retention: routine rows go after 90 days, refusals and alerts after a year", async () => {
	const day = 86_400_000;
	const now = Date.now();

	await api.env.DB.batch([
		api.env.DB.prepare("INSERT INTO audit (at, event, reason) VALUES (?, 'proxy_call', 'retention: old routine')").bind(now - 91 * day),
		api.env.DB.prepare("INSERT INTO audit (at, event, reason) VALUES (?, 'proxy_call', 'retention: recent routine')").bind(now - 89 * day),
		api.env.DB.prepare("INSERT INTO audit (at, event, reason) VALUES (?, 'proxy_denied', 'retention: old suspicious')").bind(now - 200 * day),
		api.env.DB.prepare("INSERT INTO audit (at, event, reason) VALUES (?, 'proxy_denied', 'retention: ancient suspicious')").bind(now - 366 * day)
	]);
	await worker.scheduled({ "cron": "17 3 * * *" });

	const kept = (await api.env.DB.prepare("SELECT reason FROM audit WHERE reason LIKE 'retention:%' ORDER BY id").all<{ "reason": string }>()).results.map((row) => row.reason);

	assert.deepEqual(kept, ["retention: recent routine", "retention: old suspicious"]);
});

test("refusals at the token endpoint, and oversized requests, are recorded with why", async () => {
	const unknown = `${api.env.GRANTS.newUniqueId().toString()}.secret`;
	const owner = await key();
	const { refreshToken, grantId } = await signedIn(owner);

	await server.fetch(at("/token"), from("203.0.113.50", {
		"method": "POST",
		"headers": { "content-type": "application/x-www-form-urlencoded" },
		"body": new URLSearchParams({ "grant_type": "refresh_token", "refresh_token": unknown, "client_id": "editor" }).toString()
	}));
	await server.fetch(at("/token"), from("203.0.113.51", {
		"method": "POST",
		"headers": { "content-type": "application/x-www-form-urlencoded" },
		"body": new URLSearchParams({ "grant_type": "refresh_token", "refresh_token": refreshToken, "client_id": "editor" }).toString()
	}));
	await server.fetch(at("/me"), from("203.0.113.52", {
		"headers": {
			"authorization": "DPoP x",
			"dpop": "x".repeat(9 * 1024)
		}
	}));
	await server.fetch(at("/token"), from("203.0.113.53", {
		"method": "POST",
		"headers": { "content-type": "application/x-www-form-urlencoded" },
		"body": "x".repeat(8 * 1024)
	}));

	const refused = (await rows("auth_refused")).filter((row) => row.detail === "POST /token").map((row) => row.reason);

	assert.deepEqual(refused.slice(-2), ["no such grant", "missing, or more than one"], "an unknown grant, then a refresh with no proof");
	assert.equal((await api.env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE grant_id = ? AND event = 'auth_refused'").bind(grantId).first<{ "n": number }>())?.n, 1, "the second names its grant");
	assert.deepEqual((await rows("oversized")).map((row) => [row.reason, row.detail]), [
		["header too large", "GET /me"],
		["body too large", "POST /token"]
	]);
});

test("at most 8 proxied requests in flight per sign-in; the slots come back when the answers have streamed", async () => {
	const holder = await key();
	const { accessToken, grantId } = await signedIn(holder);
	const statuses = await Promise.all(Array.from({ "length": 10 }, async () => proxied(holder, accessToken, "/github/api/repos/octo/slow")));

	assert.deepEqual(statuses.toSorted((a, b) => a - b), [
		...Array.from({ "length": 8 }, () => 200),
		429,
		429
	]);
	assert.equal((await api.env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE grant_id = ? AND event = 'rate_limited' AND reason = 'PROXY_CONCURRENCY'").bind(grantId).first<{ "n": number }>())?.n, 2);

	const again = await Promise.all(Array.from({ "length": 8 }, async () => proxied(holder, accessToken, "/github/api/repos/octo/slow")));

	assert.deepEqual(again, Array.from({ "length": 8 }, () => 200), "all eight slots free again");
});
