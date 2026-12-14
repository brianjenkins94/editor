import assert from "node:assert/strict";
import { test } from "node:test";
import { SURGE } from "../src/errors";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// Errors (README.md, O4) in workerd: a request that fails answers with an id the person can quote; the error is
// recorded under it, grouped, redacted, with its route, release and sign-in; the owner hears of a new group and of a
// surge; the admin app finds it by group or by the quoted id.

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
const { server } = api;

const { byEmail, byGitHub } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"github": github,
	"db": () => api.env.DB
});

const toOwner = (): string[] => outbox.filter((message) => message.to === ALERT_EMAIL).map((message) => message.subject.replace(/^\[unusually good local\] /u, ""));

test("a failing request answers with an id; the error is recorded under it, grouped; the owner hears of it once; the admin app finds it", async () => {
	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;

	// A table the account page reads, gone: the request fails as a bug would.
	await api.env.DB.prepare("ALTER TABLE passkeys RENAME TO passkeys_away").run();

	try {
		const failed = await editor.call("GET", "/account");
		const answer = await failed.json() as { "error": string; "id": string };

		assert.equal(failed.status, 500);
		assert.equal(answer.error, "internal");
		assert.match(answer.id, /^E-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/u);

		const again = await (await editor.call("GET", "/account")).json() as { "id": string };

		assert.notEqual(again.id, answer.id, "an id per occurrence");

		const occurrence = await api.env.DB.prepare("SELECT o.route, o.release, o.user_id, o.grant_id, o.message, e.count, e.source FROM error_occurrences o JOIN errors e ON e.fingerprint = o.fingerprint WHERE o.id = ?").bind(answer.id).first<{ "route": string; "release": string; "user_id": string; "grant_id": string | null; "message": string; "count": number; "source": string }>();

		assert.deepEqual([
			occurrence?.route,
			occurrence?.release,
			occurrence?.user_id,
			occurrence?.source,
			occurrence?.count
		], [
			"GET /account",
			"abc1234",
			me,
			"api",
			2
		], "both in one group");
		assert.ok(occurrence?.grant_id !== null);
		assert.match(occurrence?.message ?? "", /passkeys/u);
		assert.deepEqual(toOwner().filter((subject) => subject.startsWith("New error")), ["New error: Error"], "a new group, once");

		// The admin app: by group, by the quoted id (however it's typed); a viewer reads too.
		const viewer = await byGitHub(VIEWER, "admin");
		const groups = await (await viewer.call("GET", "/admin/errors")).json() as { "errors": { "fingerprint": string; "count": number; "recent": number }[] };

		assert.equal(groups.errors.length, 1);
		assert.equal(groups.errors[0]?.recent, 2);

		const group = await (await viewer.call("GET", `/admin/errors/${groups.errors[0]?.fingerprint}`)).json() as { "occurrences": { "id": string }[] };

		assert.deepEqual(group.occurrences.map((one) => one.id).toSorted(), [answer.id, again.id].toSorted());

		const found = await viewer.call("GET", `/admin/errors/occurrence/${answer.id.toLowerCase().replaceAll("-", " ")}`);

		assert.equal(found.status, 200);
		assert.equal((await found.json() as { "occurrence": { "id": string; "stack": string | null } }).occurrence.id, answer.id);
		assert.equal((await editor.call("GET", "/admin/errors")).status, 403, "an editor token can't reach it");

		// A surge: the group reaching SURGE in an hour emails once more.
		for (let count = 2; count < SURGE; count += 1) {
			await editor.call("GET", "/account");
		}

		assert.ok(toOwner().includes(`Error surging: Error, ${SURGE} in an hour`));
		await editor.call("GET", "/account");
		assert.equal(toOwner().filter((subject) => subject.startsWith("Error surging")).length, 1, "once, as it's reached");
	} finally {
		await api.env.DB.prepare("ALTER TABLE passkeys_away RENAME TO passkeys").run();
	}

	const owner = await byGitHub(OWNER, "admin");

	assert.equal((await owner.call("GET", "/admin/errors/occurrence/E-AAAA-AAAA")).status, 404);
});
