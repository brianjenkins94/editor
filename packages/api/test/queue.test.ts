import assert from "node:assert/strict";
import { test } from "node:test";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// The queue (src/queue.ts, README.md *The queue*) in workerd: a new error group is an item, once; the daily cron adds
// the week's review of agents' tool use, once a week; a viewer reads them, the owner closes one with what was done.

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
		"CLOUDFLARE_API": NOWHERE,
		"RELEASE": "abc1234"
	}
});
const { server, worker } = api;

const { at, browse, byEmail, byGitHub } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"github": github,
	"db": () => api.env.DB
});

interface Items { "items": { "id": number; "kind": string; "ref": string | null; "title": string; "detail": string | null; "closedAt": number | null; "outcome": string | null }[] }

test("a new error group is an item, once; the week's review comes from the daily cron, once a week; the owner closes one with what was done", async () => {
	const editor = await byEmail(someone());

	// A table the account page reads, gone: the request fails as a bug would, twice — one group.
	await api.env.DB.prepare("ALTER TABLE passkeys RENAME TO passkeys_away").run();

	try {
		await editor.call("GET", "/account");
		await editor.call("GET", "/account");
	} finally {
		await api.env.DB.prepare("ALTER TABLE passkeys_away RENAME TO passkeys").run();
	}

	const viewer = await byGitHub(VIEWER, "admin");
	const open = async (): Promise<Items["items"]> => (await (await viewer.call("GET", "/admin/queue")).json() as Items).items;
	const fingerprint = (await api.env.DB.prepare("SELECT fingerprint FROM errors").first<{ "fingerprint": string }>())?.fingerprint;

	assert.deepEqual((await open()).map(({ kind, ref, title }) => [kind, ref, title]), [
		["error", fingerprint, "New error: Error"]
	], "one item for the group, however often it happened");

	// Its item lost (as if adding it had failed): the group's next occurrence queues it.
	await api.env.DB.prepare("DELETE FROM queue WHERE kind = 'error'").run();
	await api.env.DB.prepare("ALTER TABLE passkeys RENAME TO passkeys_away").run();

	try {
		await editor.call("GET", "/account");
	} finally {
		await api.env.DB.prepare("ALTER TABLE passkeys_away RENAME TO passkeys").run();
	}

	assert.deepEqual((await open()).map(({ kind, ref, title }) => [kind, ref, title]), [
		["error", fingerprint, "New error: Error"]
	], "a group is never left without an item");

	// A month on, its occurrences are kept while its item is open: they're what it's looked into with.
	const occurrences = async () => (await api.env.DB.prepare("SELECT COUNT(*) AS n FROM error_occurrences").first<{ "n": number }>())?.n;

	await api.env.DB.prepare("UPDATE error_occurrences SET at = at - ?").bind(31 * 86_400_000).run();

	// The daily cron: the week's review, once; not again the next day; again a week on.
	await worker.scheduled({ "cron": "17 3 * * *" });
	await worker.scheduled({ "cron": "17 3 * * *" });
	assert.equal(await occurrences(), 3);
	assert.deepEqual((await open()).map(({ kind }) => kind), ["error", "agent-use"]);
	assert.match((await open())[1]?.detail ?? "", /agent_usage/u);
	await api.env.DB.prepare("UPDATE queue SET at = at - ?, ref = '2000-01-01' WHERE kind = 'agent-use'").bind(8 * 86_400_000).run();
	await worker.scheduled({ "cron": "17 3 * * *" });
	assert.equal((await open()).filter(({ kind }) => kind === "agent-use").length, 1, "not while one is open, though it's a week old");

	// A viewer reads; only the owner closes, and says what was done.
	const item = (await open()).find(({ kind }) => kind === "error");

	assert.equal((await viewer.call("POST", `/admin/queue/${String(item?.id)}/close`, { "outcome": "looked" })).status, 403);

	const owner = await byGitHub(OWNER, "admin");

	assert.equal((await owner.call("POST", `/admin/queue/${String(item?.id)}/close`, { "outcome": " " })).status, 400, "an outcome, said");
	assert.equal((await owner.call("POST", `/admin/queue/${String(item?.id)}/close`, { "outcome": "The passkeys table was renamed by a test: nothing to fix." })).status, 200);
	assert.equal((await owner.call("POST", `/admin/queue/${String(item?.id)}/close`, { "outcome": "again" })).status, 404, "closed already");
	assert.deepEqual((await open()).map(({ kind }) => kind), ["agent-use"]);

	// The same error again, after its item was closed: queued again, once.
	await api.env.DB.prepare("ALTER TABLE passkeys RENAME TO passkeys_away").run();

	try {
		await editor.call("GET", "/account");
		await editor.call("GET", "/account");
	} finally {
		await api.env.DB.prepare("ALTER TABLE passkeys_away RENAME TO passkeys").run();
	}

	assert.deepEqual((await open()).filter(({ kind }) => kind === "error").map(({ ref, title }) => [ref, title]), [
		[fingerprint, "Error again: Error"]
	]);
	await owner.call("POST", `/admin/queue/${String((await open()).find(({ kind }) => kind === "error")?.id)}/close`, { "outcome": "Still the test's renamed table." });

	const closed = (await (await viewer.call("GET", "/admin/queue?closed=1")).json() as Items).items;

	assert.deepEqual(closed.map(({ outcome }) => outcome), ["Still the test's renamed table.", "The passkeys table was renamed by a test: nothing to fix."]);

	// Closed and the week gone by: the next review.
	await owner.call("POST", `/admin/queue/${String((await open())[0]?.id)}/close`, { "outcome": "Reviewed: no findings." });
	await api.env.DB.prepare("UPDATE queue SET at = at - ? WHERE kind = 'agent-use'").bind(8 * 86_400_000).run();
	await worker.scheduled({ "cron": "17 3 * * *" });
	assert.deepEqual((await open()).map(({ kind }) => kind), ["agent-use"]);
	assert.equal(await occurrences(), 2, "its items closed, the month-old occurrences go");
	assert.equal((await editor.call("GET", "/admin/queue")).status, 403, "an editor token can't reach it");
});

test("an editor's report signed out is queued once two addresses sent it, or a signed-in person did: one sender can't fill the queue", async () => {
	const report = async (name: string, address: string): Promise<void> => {
		await browse(at("/errors"), {
			"method": "POST",
			"headers": { "content-type": "application/json", "cf-connecting-ip": address },
			"body": JSON.stringify({ "name": name, "message": "boom", "source": "shell" })
		});
	};

	const viewer = await byGitHub(VIEWER, "admin");
	const titles = async (): Promise<string[]> => ((await (await viewer.call("GET", "/admin/queue")).json() as Items).items).map(({ title }) => title);

	for (const name of [
		"FloodOne",
		"FloodTwo",
		"FloodThree",
		"FloodOne"
	]) {
		await report(name, "198.51.100.10");
	}

	assert.deepEqual((await titles()).filter((title) => title.includes("Flood")), [], "one address, however many names");

	await report("FloodOne", "198.51.100.11");

	const editor = await byEmail(someone());

	await editor.call("POST", "/errors", undefined, { "name": "SignedInOnce", "message": "boom", "source": "shell" });
	assert.deepEqual((await titles()).filter((title) => title.includes("Flood") || title.includes("SignedInOnce")), ["New error: FloodOne", "New error: SignedInOnce"]);
});
