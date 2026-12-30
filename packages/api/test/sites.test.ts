import type { IncomingHttpHeaders } from "node:http";
import type { KeyHolder } from "./helpers";
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSite } from "../src/site-address";
import { fetcherFor, granted, keyHolder, standIn, testApi } from "./helpers";

// Any site, for a program a signed-in person runs in the editor (F-79): what it asks for reaches the site as it asked it,
// and it gets the site's own answer. (that a redirect is answered as it is can't be seen here: the harness's network follows
// one itself, whatever the Worker asked)

const seen: { "method": string; "url": string; "headers": IncomingHttpHeaders; "body": string }[] = [];
const firstRead = Promise.withResolvers<void>();
const site = await standIn(function(request, response, body) {
	seen.push({ "method": request.method ?? "", "url": request.url ?? "", "headers": request.headers, "body": body });

	if (request.url === "/slow") {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write("data: first\n\n");
		// (the rest only once the first part has been read at the other end)
		void firstRead.promise.then(() => response.end("data: second\n\n"));

		return;
	}

	response.writeHead(418, { "content-type": "text/plain", "set-cookie": ["session=3f2a; Path=/", "theme=dark"] });
	response.end("short and stout");
});
const api = await testApi({
	"secrets": {},
	"vars": { "GITHUB_ORIGIN": site, "GITHUB_API": site, "SITE": site }
});
const at = (path: string): string => new URL(path, api.base).href;
let signing: Promise<{ "holder": KeyHolder; "accessToken": string; "grantId": string }> | undefined;

// (once the API listens, which it does as the first test starts)
async function signedIn() {
	signing ??= keyHolder(api.server, at).then(async (holder) => ({ "holder": holder, ...await granted(api.env, holder, { "githubId": 7 }) }));

	return signing;
}

async function ask(asked: { "url": string; "method": string; "headers": [string, string][] }, body = "") {
	const { holder, accessToken } = await signedIn();

	return holder.send("POST", "/fetch", {
		"accessToken": accessToken,
		"body": `${JSON.stringify(asked)}\n${body}`
	});
}

// (what the site said, and its body)
function answerOf(text: string): { "said": { "status": number; "headers": [string, string][] }; "body": string } {
	const end = text.indexOf("\n");

	return { "said": JSON.parse(text.slice(0, end)), "body": text.slice(end + 1) };
}

test("a site gets what the program sent and nothing of the browser's, and the program gets the site's own answer", async () => {
	const response = await ask({
		"url": `${site}/login?next=%2F`,
		"method": "POST",
		"headers": [["cookie", "seen=1"], ["content-type", "application/json"], ["authorization", "Bearer the-program's"]]
	}, "{\"name\":\"ann\"}");
	const { said, body } = answerOf(await response.text());
	const [request] = seen.splice(0);

	assert.equal(response.status, 200);
	assert.equal(body, "short and stout");
	assert.equal(said.status, 418);
	assert.deepEqual(said.headers.filter(([name]) => name === "set-cookie"), [["set-cookie", "session=3f2a; Path=/"], ["set-cookie", "theme=dark"]]);
	assert.deepEqual([request.method, request.url, request.body], ["POST", "/login?next=%2F", "{\"name\":\"ann\"}"]);
	assert.deepEqual([request.headers.cookie, request.headers.authorization, request.headers["user-agent"]], ["seen=1", "Bearer the-program's", "node"]);
	assert.deepEqual(["dpop", "origin", "sec-fetch-site"].filter((name) => name in request.headers), []);
});

test("a cookie as long as the site takes gets to it, however it would be written in a header of ours", async () => {
	const cookie = `seen=${"\"".repeat(12 * 1024)}`;

	assert.equal((await ask({ "url": `${site}/`, "method": "GET", "headers": [["cookie", cookie]] })).status, 200);
	assert.equal(seen.splice(0)[0].headers.cookie, cookie);
});

test("an answer comes as the site sends it, not once it has ended", { "timeout": 20_000 }, async () => {
	const response = await ask({ "url": `${site}/slow`, "method": "GET", "headers": [] });
	const decoder = new TextDecoder();
	let came = "";

	for await (const chunk of response.body) {
		came += decoder.decode(chunk as Uint8Array);

		if (came.endsWith("data: first\n\n")) {
			firstRead.resolve();
		}
	}

	assert.equal(answerOf(came).body, "data: first\n\ndata: second\n\n");
});

test("only a signed-in person's program is answered, and each call is recorded without naming the site", async () => {
	assert.equal((await fetcherFor(api.server)(at("/fetch"), { "method": "POST" })).status, 401);
	assert.equal((await ask({ "url": "not a url", "method": "GET", "headers": [] })).status, 400);

	const { results } = await api.env.DB.prepare("SELECT detail, reason FROM audit WHERE grant_id = ? AND event = 'proxy_call' ORDER BY id").bind((await signedIn()).grantId).all<{ "detail": string; "reason": string }>();

	assert.deepEqual(results.map(({ reason }) => reason), ["site 418, 15 bytes", "site 418, 15 bytes", "site 200, 27 bytes"]);
	assert.ok(results.every(({ detail }) => /^POST \/fetch #[\w-]{22}$/u.test(detail)));
});

test("what isn't a site on the internet, or is beside the API, isn't reached", async () => {
	assert.equal((await ask({ "url": "http://192.168.1.1/", "method": "GET", "headers": [] })).status, 403);

	const reached = (url: string): boolean => isSite(new URL(url), "api.unusuallygood.dev");

	assert.deepEqual(["https://example.com/", "http://example.co.uk:8080/a", "https://93.184.216.34/", "https://172.15.0.1/"].filter((url) => !reached(url)), []);
	assert.deepEqual([
		"http://localhost:5173/",
		"http://127.0.0.1/",
		"http://2130706433/",
		"http://10.0.0.8/",
		"http://172.20.0.1/",
		"http://169.254.169.254/latest/meta-data/",
		"http://[::1]/",
		"http://nas/",
		"http://printer.local/",
		"https://api.unusuallygood.dev/me",
		"https://admin.unusuallygood.dev/",
		"https://unusuallygood.dev./",
		"ftp://example.com/"
	].filter(reached), []);
});
