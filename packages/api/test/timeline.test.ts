import assert from "node:assert/strict";
import { test } from "node:test";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// Session timelines (README.md, O5) in workerd: each request through a sign-in is held by its Grant, and the admin
// app reads the sign-in's requests, audit rows and errors in order; a viewer may, an editor token may not; RETAIN after
// the sign-in ends, its requests go.

const OWNER = 9398474; // OWNERS in wrangler.jsonc's local vars
const VIEWER = 64174526; // VIEWERS
const github = { "id": 4242 };
const outbox: { "to": string; "subject": string }[] = [];
const outside = await standIn(gitHubAndOutbox(github, outbox));
const api = await testApi({
	"vars": {
		"EMAIL_OUTBOX": `${outside}/outbox`,
		"GITHUB_ORIGIN": outside,
		"GITHUB_API": outside,
		"CLOUDFLARE_API": NOWHERE
	}
});
const { server } = api;

const { at, browse, byEmail, byGitHub } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"github": github,
	"db": () => api.env.DB
});

interface Item { "kind": string; "at": number; "route"?: string; "status"?: number; "event"?: string; "id"?: string }

test("a sign-in's requests, audit rows and errors, in order, for the admin app; a viewer may read it, an editor token can't", async () => {
	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;
	const grant = (await api.env.DB.prepare("SELECT id FROM grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").bind(me).first<{ "id": string }>())?.id;

	await editor.call("GET", "/sessions");
	await editor.call("POST", "/sessions/0000000000000000000000000000000000000000000000000000000000000000/revoke", {});

	// And an error, as a bug would make one.
	await api.env.DB.prepare("ALTER TABLE passkeys RENAME TO passkeys_away").run();

	const failed = await (await editor.call("GET", "/account")).json() as { "id": string };

	await api.env.DB.prepare("ALTER TABLE passkeys_away RENAME TO passkeys").run();

	const viewer = await byGitHub(VIEWER, "admin");
	const read = await viewer.call("GET", `/admin/sessions/${grant}/timeline`);

	assert.equal(read.status, 200);

	const { session, items } = await read.json() as { "session": { "user_id": string; "client": string; "method": string }; "items": Item[] };

	assert.deepEqual([session.user_id, session.client, session.method], [me, "editor", "email"]);
	assert.deepEqual(items.filter((item) => item.kind === "request").map((item) => [item.route, item.status]), [
		["GET /account", 200],
		["GET /sessions", 200],
		["POST /sessions/:id/revoke", 404],
		["GET /account", 500]
	], "each request, as the behavior model names it, and how it went");
	assert.ok(items.some((item) => item.kind === "audit" && item.event === "login"), "its audit rows");
	assert.ok(items.some((item) => item.kind === "audit" && item.event === "auth_refused"), "the refused revoke");
	assert.ok(items.some((item) => item.kind === "error" && item.id === failed.id), "its error, by the id the person saw");
	assert.deepEqual(items.map((item) => item.at), items.map((item) => item.at).toSorted((a, b) => a - b), "in order");
	assert.equal((await editor.call("GET", `/admin/sessions/${grant}/timeline`)).status, 403, "an editor token can't");
	assert.equal((await (await byGitHub(OWNER, "admin")).call("GET", "/admin/sessions/nope/timeline")).status, 404);
});

test("past its limit, a timeline keeps a sign-in's newest audit rows: how it ended, not how it began", async () => {
	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;
	const grant = (await api.env.DB.prepare("SELECT id FROM grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").bind(me).first<{ "id": string }>())?.id;

	await api.env.DB.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO audit (at, event, grant_id) SELECT ?, 'filler', ? FROM n").bind(Date.now(), grant).run();
	await editor.call("POST", "/sessions/0000000000000000000000000000000000000000000000000000000000000000/revoke", {});

	const { items } = await (await (await byGitHub(VIEWER, "admin")).call("GET", `/admin/sessions/${grant}/timeline`)).json() as { "items": Item[] };
	const audits = items.filter((item) => item.kind === "audit");

	assert.equal(audits.length, 1000);
	assert.ok(audits.some((item) => item.event === "auth_refused"), "the newest row");
	assert.ok(!audits.some((item) => item.event === "login"), "the oldest, past the limit");
});

test("RETAIN after a sign-in ends, its requests go; before then, and while it's live, they stay", async () => {
	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;
	const id = (await api.env.DB.prepare("SELECT id FROM grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").bind(me).first<{ "id": string }>())?.id;
	const grant = api.env.GRANTS.get(api.env.GRANTS.idFromString(id));
	const day = 86_400_000;

	await grant.expireTimeline(Date.now() + 60 * day);
	assert.equal((await grant.timeline()).length, 1, "live: kept");

	await grant.revoke({
		"from": { "country": null, "ipHash": null, "traceId": null }
	});
	await grant.expireTimeline(Date.now() + 29 * day);
	assert.equal((await grant.timeline()).length, 1, "ended, but not 30 days ago");
	await grant.expireTimeline(Date.now() + 31 * day);
	assert.equal((await grant.timeline()).length, 0, "30 days after it ended: gone");
});

test("the tripwire's canary: its timeline is its audit rows and errors (it has no Grant), and it can't be ended", async () => {
	assert.equal((await browse(`${at("/cdn-cgi/handler/scheduled")}?${new URLSearchParams({ "cron": "7 * * * *" })}`)).status, 200);

	const canary = (await api.env.DB.prepare("SELECT id FROM grants WHERE label = 'canary'").first<{ "id": string }>())?.id;
	const owner = await byGitHub(OWNER, "admin");
	const read = await owner.call("GET", `/admin/sessions/${canary}/timeline`);

	assert.equal(read.status, 200, "not the namespace's id, but no error");

	const { items } = await read.json() as { "items": Item[] };

	assert.equal(items.filter((item) => item.kind === "request" || item.kind === "editor").length, 0);

	const ended = await owner.call("POST", `/admin/sessions/${canary}/revoke`, { "confirm": "revoke" });

	assert.equal(ended.status, 409);
	assert.equal((await api.env.DB.prepare("SELECT revoked_at FROM grants WHERE id = ?").bind(canary).first<{ "revoked_at": number | null }>())?.revoked_at, null, "still live: the tripwire keeps its bait");
});
