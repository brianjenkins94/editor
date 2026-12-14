import assert from "node:assert/strict";
import { test } from "node:test";
import { NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// The tripwire (README.md, O3): a request made through a user's sign-in that reads the canary account's data, or
// another user's row, is a breach: answered with nothing, the user's sign-ins ended, the kill switch on, the owner told.
// In workerd for the whole response; against a stand-in D1 for what the watched binding sees.

const ALERT_EMAIL = "owner@example.com";

const outbox: { "to": string; "subject": string; "text": string }[] = [];
const outside = await standIn(function(request, response, body) {
	outbox.push(JSON.parse(body) as typeof outbox[number]);
	response.statusCode = 202;
	response.end();
});
const api = await testApi({
	"secrets": { "ALERT_EMAIL": ALERT_EMAIL },
	"vars": {
		"EMAIL_OUTBOX": outside,
		"GITHUB_ORIGIN": NOWHERE,
		"GITHUB_API": NOWHERE,
		"CLOUDFLARE_API": NOWHERE
	}
});
const { server } = api;

const { at, browse, byEmail } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"db": () => api.env.DB
});

test("the hourly cron seeds the canary: a user, an email identity and a live sign-in, nobody's", async () => {
	assert.equal((await browse(`${at("/cdn-cgi/handler/scheduled")}?${new URLSearchParams({ "cron": "7 * * * *" })}`)).status, 200);

	const canary = await api.env.DB.prepare("SELECT u.id, i.subject, g.label FROM users u JOIN identities i ON i.user_id = u.id JOIN grants g ON g.user_id = u.id WHERE g.label = 'canary'").first<{ "id": string; "subject": string; "label": string }>();

	assert.match(canary?.subject ?? "", /^canary-[0-9a-f]{8}@unusuallygood\.dev$/u);
	assert.match(canary?.id ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/u);
});

test("a request that reads the canary's data: nothing answered, the user's sign-ins ended, the API down, the owner told", async () => {
	const address = someone();
	const thief = await byEmail(address);
	const other = await byEmail(address);
	const me = (await (await thief.call("GET", "/account")).json() as { "user": string }).user;
	const canary = await api.env.DB.prepare("SELECT id FROM grants WHERE label = 'canary'").first<{ "id": string }>();

	// As if a bug let the user's own read reach the canary's data: one of their rows now holds the canary's sign-in id.
	await api.env.DB.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, backed_up, created_at) VALUES (?, ?, 'x', 0, 0, ?)").bind(canary?.id, me, Date.now()).run();

	const answer = await thief.call("GET", "/account");

	assert.equal(answer.status, 500);
	assert.deepEqual(await answer.json(), { "error": "internal" }, "nothing of what was read");
	assert.equal((await other.call("GET", "/sessions")).status, 503, "the API is down for maintenance");
	assert.deepEqual(await (await browse(at("/status"))).json(), { "maintenance": true, "paused": [] });

	const row = await api.env.DB.prepare("SELECT reason, detail FROM audit WHERE event = 'tripwire'").first<{ "reason": string; "detail": string }>();

	assert.equal(row?.reason, "canary");
	assert.match(row?.detail ?? "", /^GET \/account · SELECT id, created_at, last_used_at, backed_up FROM passkeys/u, "the route and the query's text, no values");
	assert.equal((await api.env.DB.prepare("SELECT COUNT(*) AS n FROM grants WHERE user_id = ? AND revoked_at IS NULL").bind(me).first<{ "n": number }>())?.n, 0, "every sign-in of the user's ended");
	assert.ok(outbox.some((message) => message.to === ALERT_EMAIL && message.subject.endsWith("Tripwire: someone read data that isn't theirs")));
});

// A stand-in D1 whose every query answers `rows`, and the queries it was asked.
