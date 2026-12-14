import type { Answer } from "./helpers";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// The narrower switches (README.md, O8) in workerd: the owner pauses one part of the API from the admin app (new
// accounts, emailed codes, the GitHub proxy); that part refuses, saying so, while the rest carries on; every flip is
// audited and emailed to the owner, and /status says what's paused.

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

const { at, browse, app, form, byEmail, byGitHub, codeFor } = testBrowser(server, () => api.base, {
	"outbox": outbox,
	"github": github,
	"db": () => api.env.DB
});

const toOwner = (): typeof outbox => outbox.filter((message) => message.to === ALERT_EMAIL);

const flips = async (): Promise<string[][]> => (await api.env.DB.prepare("SELECT event, reason FROM audit WHERE event IN ('switch_paused', 'switch_resumed') ORDER BY id").all<{ "event": string; "reason": string }>()).results.map((row) => [row.event, row.reason]);

async function flip(owner: Awaited<ReturnType<typeof byGitHub>>, name: string, turn: "pause" | "resume", reason?: string): Promise<Answer> {
	return owner.call("POST", "/admin/switches", {
		"name": name,
		"turn": turn,
		...reason === undefined
			? {}
			: { "reason": reason }
	});
}

const status = async (): Promise<unknown> => (await browse(at("/status"))).json();

test("emailed codes paused: no code goes out, the sign-in page stops offering email; GitHub carries on; resumed, as before", async () => {
	const owner = await byGitHub(OWNER, "admin");
	const viewer = await byGitHub(VIEWER, "admin");

	assert.equal((await flip(viewer, "email-codes", "pause")).status, 403, "the owner's only");
	assert.equal((await flip(owner, "everything", "pause")).status, 400, "only the switches there are");
	assert.equal((await flip(owner, "email-codes", "pause", "codes flooding")).status, 200);
	assert.deepEqual(await status(), {
		"maintenance": false,
		"paused": ["email-codes"]
	});

	const signingIn = await app("editor");

	assert.deepEqual((await (await browse(at("/auth/attempt"), { "cookie": signingIn.cookie })).json() as { "methods": string[] }).methods.includes("email"), false, "not offered");

	const refused = await form("/auth/email", signingIn.cookie, {
		"address": someone()
	});

	assert.equal(refused.status, 503);
	assert.equal((await refused.json() as { "reason": string }).reason, "Emailed codes are paused for now. Sign in another way, or try again later.");
	assert.equal((await byGitHub(4242)).cookie !== "", true, "GitHub sign-in carries on");

	assert.equal((await flip(owner, "email-codes", "resume")).status, 200);
	assert.deepEqual(await status(), { "maintenance": false, "paused": [] });
	await byEmail(someone());
	assert.deepEqual(await flips(), [
		["switch_paused", "email-codes"],
		["switch_resumed", "email-codes"]
	]);
	assert.equal(toOwner().length, 2, "each flip emailed");
	assert.match(toOwner()[0]?.text ?? "", /Why: codes flooding/u);
});

test("new accounts paused: a first sign-in by email or GitHub is refused, after the code; an existing account signs in as usual", async () => {
	const owner = await byGitHub(OWNER, "admin");
	const known = someone();

	await byEmail(known);
	assert.equal((await flip(owner, "sign-ups", "pause")).status, 200);

	// A new address: the code goes out (whether an account exists isn't said), and the account isn't made.
	const stranger = someone();
	const signingIn = await app("editor");

	await form("/auth/email", signingIn.cookie, { "address": stranger });

	const verified = await form("/auth/email/verify", signingIn.cookie, {
		"code": codeFor(stranger)
	});

	assert.equal(verified.status, 503);
	assert.equal((await verified.json() as { "reason": string }).reason, "New accounts are paused for now. If you already have one, sign in with it.");
	assert.equal(await api.env.DB.prepare("SELECT 1 FROM identities WHERE subject = ?").bind(stranger).first(), null, "no account made");

	// A new GitHub user: back to the app with temporarily_unavailable.
	const byNewGitHub = await app("editor");
	const toGitHub = new URL((await browse(at("/auth/github"), { "cookie": byNewGitHub.cookie })).headers.get("location"));

	github.id = 777_001;

	const landing = new URL((await browse(`${at("/auth/github/callback")}?${new URLSearchParams({
		"code": "github-code",
		"state": toGitHub.searchParams.get("state")
	})}`, { "cookie": byNewGitHub.cookie })).headers.get("location"));

	assert.equal(landing.searchParams.get("error"), "temporarily_unavailable");
	assert.equal(await api.env.DB.prepare("SELECT 1 FROM identities WHERE provider = 'github' AND subject = '777001'").first(), null);

	// Known people: as usual.
	await byEmail(known);
	await byGitHub(4242);
	assert.equal((await flip(owner, "sign-ups", "resume")).status, 200);
	await byEmail(stranger);
});

test("the GitHub proxy paused: its calls and cloning refused, saying so; the rest of the API carries on", async () => {
	const owner = await byGitHub(OWNER, "admin");
	const editor = await byGitHub(4242);

	assert.equal((await flip(owner, "github-proxy", "pause")).status, 200);

	const call = await editor.call("GET", "/github/api/user");

	assert.equal(call.status, 503);
	assert.deepEqual(await call.json(), { "error": "paused", "switch": "github-proxy", "reason": "Reaching GitHub through the API is paused for now." });
	assert.equal((await editor.call("GET", "/github/git/octocat/hello.git/info/refs?service=git-upload-pack")).status, 503);
	assert.equal((await editor.call("GET", "/account")).status, 200, "the rest carries on");
	const me = await (await owner.call("GET", "/admin/me")).json() as { "switches": { "name": string; "what": string; "paused": { "by": string } | null }[] };

	assert.deepEqual(me.switches.map((each) => [each.name, each.what, each.paused !== null]), [
		["sign-ups", "New accounts", false],
		["email-codes", "Emailed codes", false],
		["github-proxy", "The GitHub proxy", true]
	], "the admin app sees them all");
	assert.match(me.switches[2]?.paused?.by ?? "", /^user:/u);

	assert.equal((await flip(owner, "github-proxy", "resume")).status, 200);
	assert.notEqual((await editor.call("GET", "/github/api/user")).status, 503);
});
