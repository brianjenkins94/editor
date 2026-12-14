import assert from "node:assert/strict";
import { test } from "node:test";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// The kill switch (README.md, O1) in workerd: the owner turns it on from the admin app; then the API is "Down for
// maintenance" to everyone but the owner's way back in; every flip is audited and emailed to the owner, a break-glass
// flip made straight in D1 too; off again, all is as before.

const OWNER = 9398474; // OWNERS in wrangler.jsonc's local vars
const VIEWER = 64174526; // VIEWERS
const ALERT_EMAIL = "owner@example.com";
const github = { "id": 4242 };
const outbox: { "to": string; "subject": string; "text": string }[] = [];
const outside = await standIn(gitHubAndOutbox(github, outbox));
const api = await testApi({
	"secrets": { "ALERT_EMAIL": ALERT_EMAIL },
	"vars": {
		"EMAIL_OUTBOX": `${outside}/outbox`,
		"GITHUB_ORIGIN": outside,
		"GITHUB_API": outside,
		"CLOUDFLARE_API": NOWHERE
	}
});
const { server } = api;

const { at, browse, app, byEmail, byGitHub } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"github": github,
	"db": () => api.env.DB
});

const toOwner = (): typeof outbox => outbox.filter((message) => message.to === ALERT_EMAIL);

const flips = async (): Promise<{ "event": string; "reason": string; "detail": string }[]> => (await api.env.DB.prepare("SELECT event, reason, detail FROM audit WHERE event IN ('maintenance_on', 'maintenance_off') ORDER BY id").all<{ "event": string; "reason": string; "detail": string }>()).results;

test("the owner turns it on: the API is down for everyone else, the owner's way back in stays open; off, all is as before", async () => {
	const owner = await byGitHub(OWNER, "admin");
	const viewer = await byGitHub(VIEWER, "admin");
	const editor = await byEmail(someone());

	assert.equal((await editor.call("GET", "/account")).status, 200);
	assert.equal((await viewer.call("POST", "/admin/maintenance", { "turn": "on" })).status, 403, "a viewer can't flip it");

	const on = await owner.call("POST", "/admin/maintenance", { "turn": "on", "reason": "looking into something" });

	assert.equal(on.status, 200);
	assert.equal((await on.json() as { "on": boolean }).on, true);

	// Everyone else: down, saying only that, before any other work.
	const refused = await editor.call("GET", "/account");

	assert.equal(refused.status, 503);
	assert.deepEqual(await refused.json(), { "error": "maintenance", "reason": "Down for maintenance" });
	assert.equal(refused.headers.get("retry-after"), "300");
	assert.equal((await viewer.call("GET", "/admin/me")).status, 503, "the admin API is the owner's only");
	assert.equal((await browse(at("/auth/email"), {
		"method": "POST",
		"headers": { "content-type": "application/x-www-form-urlencoded" },
		"body": "address=a%40example.com"
	})).status, 503);
	assert.deepEqual(await (await browse(at("/status"))).json(), { "maintenance": true, "paused": [] });
	assert.equal((await browse(at("/health"))).status, 200);

	// The editor can't even start a sign-in; the admin app can, by GitHub or a passkey only.
	assert.equal((await app("editor")).cookie, "", "the editor's push refused, so no attempt");

	const adminAttempt = await app("admin");

	assert.deepEqual(await (await browse(at("/auth/attempt"), { "cookie": adminAttempt.cookie })).json(), {
		"client": "admin",
		"name": "the admin app",
		"methods": ["github", "passkey"]
	});

	// The owner signs in again and sees why; the switch goes off.
	const again = await byGitHub(OWNER, "admin");
	const me = await (await again.call("GET", "/admin/me")).json() as { "maintenance": { "on": boolean; "reason": string; "by": string } };

	assert.equal(me.maintenance.on, true);
	assert.equal(me.maintenance.reason, "looking into something");
	assert.match(me.maintenance.by, /^user:/u);
	assert.equal((await again.call("POST", "/admin/maintenance", { "turn": "off" })).status, 200);
	assert.equal((await editor.call("GET", "/account")).status, 200, "back as before");

	// Both flips audited and emailed to the owner.
	assert.deepEqual((await flips()).map((flip) => [flip.event, flip.reason]), [
		["maintenance_on", "looking into something"],
		["maintenance_off", null]
	]);
	assert.equal(toOwner().length, 2, "each flip emailed");
	assert.match(toOwner()[0]?.text ?? "", /Why: looking into something/u);
});

test("a break-glass flip, made straight in D1, is noticed by the next request: down, audited, the owner emailed, once", { "timeout": 30_000 }, async () => {
	const before = toOwner().length;
	const editor = await byEmail(someone());

	await api.env.DB.prepare("INSERT INTO switches (name, paused, reason, by, at, noticed) VALUES ('maintenance', 1, 'break glass test', 'break glass', ?, 0) ON CONFLICT (name) DO UPDATE SET paused = excluded.paused, reason = excluded.reason, by = excluded.by, at = excluded.at, noticed = 0").bind(Date.now()).run();

	// An isolate reads the switch at most every 10 seconds.
	await new Promise((resolve) => {
		setTimeout(resolve, 10_500);
	});

	assert.equal((await editor.call("GET", "/account")).status, 503);
	assert.equal((await browse(at("/status"))).status, 200);
	assert.deepEqual((await flips()).at(-1), { "event": "maintenance_on", "reason": "break glass test", "detail": "by break glass" });
	assert.equal(toOwner().length, before + 1, "noticed once, however many requests read it");

	await api.env.DB.prepare("INSERT INTO switches (name, paused, reason, by, at, noticed) VALUES ('maintenance', 0, NULL, 'break glass', ?, 0) ON CONFLICT (name) DO UPDATE SET paused = excluded.paused, reason = excluded.reason, by = excluded.by, at = excluded.at, noticed = 0").bind(Date.now()).run();
	await new Promise((resolve) => {
		setTimeout(resolve, 10_500);
	});
	assert.equal((await editor.call("GET", "/account")).status, 200);
	assert.equal((await flips()).at(-1)?.event, "maintenance_off");
});

test("every alert to the owner is logged, with whether it was sent; the Mail page lists them, and sends a test one", async () => {
	const owner = await byGitHub(OWNER, "admin");
	const read = async (): Promise<{ "configured": boolean; "alerts": { "subject": string; "status": string; "text": string }[] }> => (await owner.call("GET", "/admin/alerts")).json() as Promise<{ "configured": boolean; "alerts": { "subject": string; "status": string; "text": string }[] }>;
	const before = toOwner().length;

	assert.equal((await owner.call("POST", "/admin/alerts/test", {})).status, 200);

	const alerts = await read();

	assert.equal(alerts.configured, true);
	assert.equal(alerts.alerts[0]?.status, "sent", "taken by the outbox; no delivery report here");
	assert.ok(alerts.alerts.some((alert) => alert.text.includes("Why: looking into something")), "the earlier flips are there too, with what they said");
	assert.equal(toOwner().length, before + 1, "the test alert emailed");
	assert.equal((await (await byGitHub(VIEWER, "admin")).call("POST", "/admin/alerts/test", {})).status, 403, "a viewer can look, not send");
});

test("past five alerts in fifteen minutes, the rest are held: logged for the Mail page, not emailed; the fifth says so", async () => {
	await api.env.DB.prepare("DELETE FROM alerts").run();

	const owner = await byGitHub(OWNER, "admin");
	const before = toOwner().length;

	for (let count = 0; count < 7; count += 1) {
		await owner.call("POST", "/admin/alerts/test", {});
	}

	assert.equal(toOwner().length - before, 5, "five emailed");
	assert.match(toOwner().at(-1)?.text ?? "", /This is the 5th alert in 15 minutes/u);

	const { alerts } = await (await owner.call("GET", "/admin/alerts")).json() as { "alerts": { "status": string; "detail": string | null }[] };

	assert.equal(alerts.length, 7, "all seven logged");
	assert.deepEqual(alerts.slice(0, 2).map((alert) => alert.status), ["not sent", "not sent"], "the last two held");
});
