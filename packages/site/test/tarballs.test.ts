/**
 * editor.unusuallygood.dev's package addresses (src/tarballs.ts): a version redirects to its release's tarball on GitHub,
 * `latest` to the newest published version's own address (or the Pages copy while none is published), `prerelease` to the
 * Pages copy; anything else is the static site. GitHub's API is stood in for.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const asset = (tag: string, date: string) => ({ "name": `app-window.${date}.tgz`, "browser_download_url": `https://github.com/someone/thing/releases/download/${tag}/app-window.${date}.tgz` });

let listed: unknown[] = [];
let status = 200;
const asked: { "url": string; "authorization": string | null }[] = [];

globalThis.fetch = (async (url: string, init?: RequestInit) => {
	asked.push({ "url": String(url), "authorization": new Headers(init?.headers).get("Authorization") });

	if (String(url).includes("/releases/download/")) {
		return status === 200 ? new Response(new Uint8Array([31, 139, 8]), { "headers": { "Content-Length": "3" } }) : new Response("", { "status": status });
	}

	return status === 200 ? Response.json(listed) : new Response("", { "status": status });
}) as typeof fetch;

const { "default": worker } = await import("../src/tarballs.ts");

async function ask(path: string, env: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<{ "status": number; "location": string | null; "cache": string | null; "cors": string | null; "served": boolean; "text": string }> {
	let served = false;
	const response = await worker.fetch(new Request(`https://editor.unusuallygood.dev${path}`, { "headers": headers }), { "ASSETS": { "fetch": async () => {
		served = true;

		return new Response("the editor");
	} }, ...env } as never, { "waitUntil": () => undefined, "passThroughOnException": () => undefined } as never);

	return { "status": response.status, "location": response.headers.get("Location"), "cache": response.headers.get("Cache-Control"), "cors": response.headers.get("Access-Control-Allow-Origin"), "served": served, "text": await response.text() };
}

test("a version redirects to its release's tarball, kept for good", async () => {
	listed = [
		{ "tag_name": "components/app-window@0.2.0", "draft": false, "prerelease": false, "assets": [asset("components/app-window@0.2.0", "2026-11-20")] },
		{ "tag_name": "components/app-window@0.3.0", "draft": true, "prerelease": false, "assets": [] }
	];

	const answer = await ask("/env/someone/thing/components/app-window@0.2.0.tgz");

	assert.equal(answer.status, 302);
	assert.equal(answer.location, "https://github.com/someone/thing/releases/download/components/app-window@0.2.0/app-window.2026-11-20.tgz");
	assert.match(answer.cache ?? "", /immutable/u);
	assert.equal((await ask("/env/someone/thing/components/app-window@0.3.0.tgz")).status, 404, "a draft isn't published");
});

test("a page's fetch of a version gets the release's bytes, since GitHub's downloads send no CORS headers", async () => {
	listed = [{ "tag_name": "components/app-window@0.2.0", "draft": false, "prerelease": false, "assets": [asset("components/app-window@0.2.0", "2026-11-20")] }];
	asked.length = 0;

	const answer = await ask("/env/someone/thing/components/app-window@0.2.0.tgz", {}, { "Sec-Fetch-Mode": "cors" });

	assert.deepEqual([answer.status, answer.cors, answer.location], [200, "*", null]);
	assert.match(answer.cache ?? "", /immutable/u);
	assert.equal(asked.at(-1)?.url, "https://github.com/someone/thing/releases/download/components/app-window@0.2.0/app-window.2026-11-20.tgz");
	assert.equal((await ask("/env/someone/thing/components/app-window@0.2.0.tgz", {}, { "Sec-Fetch-Mode": "navigate" })).status, 302, "a link opened is still the redirect");
	assert.equal((await ask("/env/someone/thing/components/app-window@latest.tgz", {}, { "Sec-Fetch-Mode": "cors" })).location, "https://editor.unusuallygood.dev/env/someone/thing/components/app-window@0.2.0.tgz", "latest still names the version, which the page then fetches");
});

test("latest is the newest published version of the workspace's own series, by its address", async () => {
	listed = [
		{ "tag_name": "components/app-window@0.9.0", "draft": false, "prerelease": false, "assets": [] },
		{ "tag_name": "components/app-window@0.10.0", "draft": false, "prerelease": false, "assets": [] },
		{ "tag_name": "components/app-window@0.11.0", "draft": true, "prerelease": false, "assets": [] },
		{ "tag_name": "components/app-window@0.12.0", "draft": false, "prerelease": true, "assets": [] },
		{ "tag_name": "packages/hub@9.0.0", "draft": false, "prerelease": false, "assets": [] }
	];

	const answer = await ask("/env/someone/thing/components/app-window@latest.tgz");

	assert.deepEqual([answer.status, answer.location], [302, "https://editor.unusuallygood.dev/env/someone/thing/components/app-window@0.10.0.tgz"]);
	assert.doesNotMatch(answer.cache ?? "", /immutable/u);
});

test("with none published yet, latest — and prerelease always — is Pages' copy", async () => {
	listed = [{ "tag_name": "components/app-window@0.1.0", "draft": true, "prerelease": false, "assets": [] }];

	assert.equal((await ask("/env/someone/thing/components/app-window@latest.tgz")).location, "https://someone.github.io/thing/components/app-window@latest.tgz");
	asked.length = 0;
	assert.equal((await ask("/env/someone/thing/components/app-window@prerelease.tgz")).location, "https://someone.github.io/thing/components/app-window@prerelease.tgz");
	assert.equal(asked.length, 0, "prerelease asks GitHub nothing");
});

test("what isn't a package's address is the editor; what can't be answered says why", async () => {
	assert.equal((await ask("/env/someone/thing")).served, true);
	assert.equal((await ask("/env/someone/thing/components/app-window@soon.tgz")).status, 404);

	status = 403;
	assert.match((await ask("/env/someone/thing/components/app-window@1.0.0.tgz")).text, /GitHub didn't list someone\/thing's releases \(403\)/u);
	status = 404;
	assert.equal((await ask("/env/someone/thing/components/app-window@1.0.0.tgz")).status, 404);
	status = 200;
});

test("a token, when it's set, is GitHub's to see", async () => {
	listed = [];
	asked.length = 0;
	await ask("/env/someone/thing/components/app-window@latest.tgz", { "GITHUB_TOKEN": "t" });
	assert.equal(asked[0].authorization, "Bearer t");
	await ask("/env/someone/thing/components/app-window@latest.tgz");
	assert.equal(asked[1].authorization, null);
});
