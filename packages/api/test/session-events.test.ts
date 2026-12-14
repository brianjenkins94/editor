import assert from "node:assert/strict";
import { test } from "node:test";
import { gitHubAndOutbox, NOWHERE, someone, standIn, testApi, testBrowser } from "./helpers";

// What the editor reports (README.md, O6) in workerd: a signed-in session's events onto its timeline, in the fixed
// vocabulary only, a repository by its keyed tag; its uncaught errors, signed in (on the timeline, with the user) or
// not (nothing of who but a daily IP hash), each under the id the editor shows.

const OWNER = 9398474; // OWNERS in wrangler.jsonc's local vars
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

const grantOf = async (user: string): Promise<string> => (await api.env.DB.prepare("SELECT id FROM grants WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").bind(user).first<{ "id": string }>())?.id;

interface Item { "kind": string; "name"?: string; "detail"?: string | null }

test("a signed-in session's events go onto its timeline: the vocabulary only, a repository by its tag; signed out, none are taken", async () => {
	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;
	const sent = await editor.call("POST", "/session/events", undefined, {
		"events": [
			{ "name": "page.shown" },
			{ "name": "repo.loaded", "detail": "octo/private-thing" },
			{ "name": "command.run", "detail": "workbench.action.files.save" },
			{ "name": "pane.opened", "detail": "workbench.view.explorer" },
			{ "name": "keystroke", "detail": "a" },
			{ "name": "command.run", "detail": "not a command id; drop table" }
		]
	});

	assert.deepEqual(await sent.json(), { "kept": 5 }, "the keystroke dropped; the bad detail dropped, the event kept");
	assert.equal((await browse(at("/session/events"), {
		"method": "POST",
		"headers": { "content-type": "application/json" },
		"body": JSON.stringify({
			"events": [
				{ "name": "page.shown" }
			]
		})
	})).status, 401, "signed out: nothing");

	const owner = await byGitHub(OWNER, "admin");
	const { items } = await (await owner.call("GET", `/admin/sessions/${await grantOf(me)}/timeline`)).json() as { "items": Item[] };
	const editorItems = items.filter((item) => item.kind === "editor");

	assert.deepEqual(editorItems.map((item) => item.name), [
		"page.shown",
		"repo.loaded",
		"command.run",
		"pane.opened",
		"command.run"
	]);
	assert.match(editorItems[1]?.detail ?? "", /^repo#/u, "a repository's keyed tag, never its name");
	assert.equal(JSON.stringify(items).includes("private-thing"), false);
	assert.equal(editorItems[4]?.detail, null);
});

test("an editor error, signed out: recorded with an id, nothing of who but a daily IP hash; signed in: the user, and the timeline has it", async () => {
	const anonymous = await browse(at("/errors"), {
		"method": "POST",
		"headers": { "content-type": "application/json", "cf-connecting-ip": "198.51.100.77" },
		"body": JSON.stringify({
			"name": "TypeError",
			"message": "x is undefined for someone@example.com",
			"stack": "TypeError: x\n    at render (shell.js:1:2)",
			"source": "shell",
			"release": "abc1234",
			"breadcrumbs": ["page.shown", "keystroke", "repo.loaded"]
		})
	});
	const { id } = await anonymous.json() as { "id": string };

	assert.match(id, /^E-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/u);

	const row = await api.env.DB.prepare("SELECT o.user_id, o.grant_id, o.ip_hash, o.message, o.route, o.release, o.breadcrumbs, e.source FROM error_occurrences o JOIN errors e ON e.fingerprint = o.fingerprint WHERE o.id = ?").bind(id).first<{ "user_id": string | null; "grant_id": string | null; "ip_hash": string; "message": string; "route": string; "release": string; "breadcrumbs": string; "source": string }>();

	assert.deepEqual([
		row?.user_id,
		row?.grant_id,
		row?.route,
		row?.release,
		row?.source,
		row?.breadcrumbs
	], [
		null,
		null,
		"editor shell",
		"abc1234",
		"editor",
		"page.shown,repo.loaded"
	]);
	assert.match(row?.ip_hash ?? "", /^[\w-]{22}$/u, "the IP only as its keyed hash");
	assert.equal(row?.message, "x is undefined for «email»");

	const editor = await byEmail(someone());
	const me = (await (await editor.call("GET", "/account")).json() as { "user": string }).user;
	const { "id": signedInId } = await (await editor.call("POST", "/errors", undefined, { "name": "Error", "message": "boom", "source": "workbench" })).json() as { "id": string };
	const signed = await api.env.DB.prepare("SELECT user_id, ip_hash FROM error_occurrences WHERE id = ?").bind(signedInId).first<{ "user_id": string; "ip_hash": string | null }>();

	assert.deepEqual([signed?.user_id, signed?.ip_hash], [me, null]);

	const owner = await byGitHub(OWNER, "admin");
	const { items } = await (await owner.call("GET", `/admin/sessions/${await grantOf(me)}/timeline`)).json() as { "items": (Item & { "id"?: string })[] };

	assert.ok(items.some((item) => item.kind === "editor" && item.name === "error" && item.detail === signedInId), "its event, by id");
	assert.ok(items.some((item) => item.kind === "error" && item.id === signedInId), "and the error itself");
});

test("a release's source maps (O7) are the admin app's to read, by release and path; never a path out of the release", async () => {
	const map = {
		"version": 3,
		"sources": ["packages/editor/shell/shell.tsx"],
		"names": [],
		"mappings": "AAAA"
	};

	await api.env.SOURCE_MAPS.put("abc1234/__vscode__/workbench.js.map", JSON.stringify(map));

	const owner = await byGitHub(OWNER, "admin");
	const read = await owner.call("GET", "/admin/errors/maps/abc1234/__vscode__/workbench.js.map");

	assert.equal(read.status, 200);
	assert.deepEqual(await read.json(), map);
	assert.equal((await owner.call("GET", "/admin/errors/maps/abc1234/__vscode__/main.js.map")).status, 404, "not kept");
	assert.equal((await owner.call("GET", "/admin/errors/maps/abc1234/__vscode__/%2E%2E/x.js.map")).status, 404, "no way out of the release");
	assert.equal((await owner.call("GET", "/admin/errors/maps/abc1234/__vscode__/workbench.js")).status, 404, "maps only");
	assert.equal((await (await byEmail(someone())).call("GET", "/admin/errors/maps/abc1234/__vscode__/workbench.js.map")).status, 403, "the editor's sign-in isn't the admin app's");
});
