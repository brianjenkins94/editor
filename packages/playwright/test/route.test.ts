import type { RouteAnswer, Routed } from "../src";
import type { Driver } from "../src/locator";
import assert from "node:assert/strict";

import * as http from "node:http";
import { after, before, test } from "node:test";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";

const { Page } = await import("../src");
const { contextRoutes, crossing, matchesCrossed } = await import("../src/route");

let browser;
let server;
let origin;

before(async () => {
	server = http.createServer((request, response) => {
		response.setHeader("access-control-allow-origin", "*");
		response.end(request.url === "/"
			? "<!doctype html><title>routes</title>"
			: "real");
	});
	await new Promise((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	origin = `http://127.0.0.1:${String(server.address().port)}`;
	browser = await launchChromium();
});

after(async () => {
	await browser?.close();
	server?.close();
});

const PATHS = [
	"/api/users",
	"/api/users/7",
	"/api/users?page=2",
	"/assets/app.js",
	"/assets/deep/app.css",
	"/api/v2/items",
	"/data.json",
	"/a?b"
];
const ROUTES = [
	"**/api/users",
	"**/api/*",
	"**/api/**",
	"**/*.{js,css}",
	"**/assets/*.js",
	"**/data.json",
	/\/api\/users\/\d+$/u,
	"**/a?b",
	`http://127.0.0.1:*/api/users`
];

test("a route's glob or RegExp matches what Playwright's matches", async () => {
	const page = await browser.newPage();
	const at = origin;

	await page.goto(at);

	for (const route of ROUTES) {
		const caught = [];

		await page.route(route, async (handled) => {
			caught.push(new URL(handled.request().url()).pathname + new URL(handled.request().url()).search);
			await handled.fulfill({ "body": "routed" });
		});

		for (const path of PATHS) {
			await page.evaluate(async (url) => fetch(url).then((response) => response.text()), `${at}${path}`);
		}

		await page.unrouteAll();

		const ours = PATHS.filter((path) => matchesCrossed(crossing(route), `${at}${path}`));

		assert.deepEqual(ours, caught, `${String(route)}: Playwright caught ${JSON.stringify(caught)}, ours ${JSON.stringify(ours)}`);
	}

	await page.close();
});

// A driver standing in for the shell: what the page asks it to hold, and held requests handed out as the test says.
// (an answer, any of RouteAnswer's kinds, read as the test reads it)
interface Told { "fulfill"?: { "status": number; "headers": Record<string, string>; "body": string }; "abort"?: string; "continue"?: true }

function shell() {
	const told = {
		"answers": new Map<string, (answer: Told) => void>()
	};
	let handOut: (held: Routed[]) => void;
	const next: Routed[] = [];
	const driver: Driver = {
		"run": async () => ({ "done": true }),
		"routes": async () => {},
		"routed": async () => (next.length > 0
			? next.splice(0)
			: new Promise((resolve) => { handOut = resolve; })),
		"answer": async (id, answer: RouteAnswer) => {
			told.answers.get(id)?.(answer);
		}
	};

	return {
		"hold": (held) => {
			const answered = new Promise<Told>((resolve) => {
				told.answers.set(held.id, resolve);
			});

			if (handOut === undefined) {
				next.push(held);
			} else {
				handOut([held]);
				handOut = undefined;
			}

			return answered;
		},
		"driver": driver
	};
}

function held(id, url, extra = {}) {
	return {
		"id": id,
		"url": url,
		"method": "GET",
		"headers": {},
		"resourceType": "fetch",
		...extra
	};
}

const text = (answer) => new TextDecoder().decode(Uint8Array.from(atob(answer.fulfill.body), (character) => character.codePointAt(0)));

test("the newest route answers first; fallback hands it to the one before; times runs out; a throw aborts", async () => {
	const { hold, driver } = shell();
	const page = new Page(driver);

	await page.route("**/api/**", async (route) => route.fulfill({
		"status": 201,
		"json": { "from": "older" }
	}));
	await page.route("**/api/users", async (route) => route.fallback());
	await page.route("**/api/once", async (route) => route.fulfill({ "body": "once" }), { "times": 1 });
	await page.route((url) => url.pathname === "/broken", async () => {
		throw new Error("nope");
	});

	const older = await hold(held("1", "http://x/api/users"));

	assert.equal(older.fulfill.status, 201);
	assert.equal(older.fulfill.headers["content-type"], "application/json");
	assert.deepEqual(JSON.parse(text(older)), { "from": "older" });

	assert.equal(text(await hold(held("2", "http://x/api/once"))), "once");
	assert.equal(text(await hold(held("3", "http://x/api/once"))), "{\"from\":\"older\"}", "once, then the route before it");
	assert.match((await hold(held("4", "http://x/broken"))).abort, /nope/u);
	assert.deepEqual(await hold(held("5", "http://x/elsewhere")), { "continue": true });

	await page.unrouteAll();
});

test("a context's routes are its pages', whichever came first, after each page's own, and a file is an answer", async () => {
	const [one, two] = [shell(), shell()];
	const [first, second] = [
		new Page({ ...one.driver, "read": async (path) => new TextEncoder().encode(`the file ${path}`) }),
		new Page(two.driver)
	];
	const context = contextRoutes();

	await context.join(first);
	await context.route(/\/maps\//u, async (route) => route.fulfill({ "path": "assets/map one.json" }));
	await context.route("**/said", async (route) => route.fulfill({ "body": "the context's" }));
	await context.join(second);
	await first.route("**/said", async (route) => route.fulfill({ "body": "its own" }));

	const map = await one.hold(held("1", "http://x/maps/one"));

	assert.equal(text(map), "the file assets/map one.json");
	assert.equal(map.fulfill.headers["content-type"], "application/json");
	assert.equal(text(await one.hold(held("2", "http://x/said"))), "its own");
	assert.equal(text(await two.hold(held("3", "http://x/said"))), "the context's");

	await context.unrouteAll();
	assert.equal(text(await one.hold(held("4", "http://x/said"))), "its own");
	assert.deepEqual(await one.hold(held("5", "http://x/maps/one")), { "continue": true });
	await first.unrouteAll();
});

test("what a handler reads of the request, and continue, abort and fulfill's own headers and bytes", async () => {
	const { hold, driver } = shell();
	const page = new Page(driver);
	let read;

	await page.route("**/post", async (route, request) => {
		read = [
			request.method(),
			request.postData(),
			request.postDataJSON(),
			request.headers()["x-test"],
			request.resourceType()
		];
		await route.fulfill({
			"status": 404,
			"headers": { "X-Made": "here" },
			"contentType": "text/plain",
			"body": new Uint8Array([104, 105])
		});
	});
	await page.route("**/go", async (route) => route.continue());
	await page.route("**/stop", async (route) => route.abort("blockedbyclient"));

	const posted = await hold(held("1", "http://x/post", {
		"method": "POST",
		"headers": { "x-test": "yes" },
		"body": btoa("{\"a\":1}")
	}));

	assert.deepEqual(read, [
		"POST",
		"{\"a\":1}",
		{ "a": 1 },
		"yes",
		"fetch"
	]);
	assert.deepEqual([
		posted.fulfill.status,
		posted.fulfill.headers,
		text(posted)
	], [
		404,
		{ "x-made": "here", "content-type": "text/plain" },
		"hi"
	]);
	assert.deepEqual(await hold(held("2", "http://x/go")), { "continue": true });
	assert.deepEqual(await hold(held("3", "http://x/stop")), { "abort": "blockedbyclient" });
	await page.unrouteAll();
});
