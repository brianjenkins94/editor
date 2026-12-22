/**
 * The admin app (packages/admin), served by its own `npm run dev` in the editor and signed in, as the owner has it: each
 * page shows what the API answers, and what the owner does there (a sign-in ended, a queue item closed, the API taken
 * down) is asked of the API. The architecture is drawn from the wrangler configs its vite.config.ts's plugin reads. The
 * API is the test's own (api-stand-in.ts), routed (page.route): nothing real is touched. Runs in the editor: Run Spec.
 */
import { expect, test } from "@playwright/test";

import { apiStandIn, TEST_API } from "./api-stand-in";
import { serveFolder } from "./editor";

const OWNER = "0a1b2c3d-owner";
const GUEST = "4e5f6a7b-guest";
const NOW = Date.now();
const HOUR = 3_600_000;

function session(id, userId, githubId, client, label) {
	return {
		"id": id,
		"client": client,
		"label": label,
		"createdAt": NOW - 5 * HOUR,
		"lastUsedAt": NOW - HOUR,
		"revokedAt": null,
		"current": client === "admin",
		"userId": userId,
		"githubId": githubId
	};
}

const SESSIONS = [
	session("5e551011-owner", OWNER, 4242, "admin", "Brave on Windows"),
	session("5e551022-guest", GUEST, 4343, "editor", "Firefox on Linux")
];

function audit(id, event, userId, reason) {
	return {
		"id": id,
		"at": NOW - id * 60_000,
		"event": event,
		"userId": userId,
		"grantId": null,
		"country": "US",
		"ipHash": "abcdef0123",
		"reason": reason,
		"detail": null,
		"traceId": null
	};
}

const AUDIT = [
	audit(1, "login", GUEST, null),
	audit(2, "auth_refused", null, "state mismatch")
];
const GROUP = {
	"fingerprint": "f1f2f3f4",
	"source": "editor",
	"name": "RangeError",
	"message": "out of range",
	"route": "/",
	"first_seen": NOW - 9 * HOUR,
	"last_seen": NOW - HOUR,
	"count": 3,
	"releases": "abc1234",
	"recent": 2
};
const OCCURRENCE = {
	"id": "E-ABCD-EFGH",
	"at": NOW - HOUR,
	"route": "/",
	"release": "abc1234",
	"trace_id": "trace-1",
	"grant_id": null,
	"user_id": GUEST,
	"message": "out of range",
	"name": "RangeError",
	"source": "editor",
	"count": 3,
	"fingerprint": "f1f2f3f4",
	"breadcrumbs": "page shown,run started",
	"stack": "RangeError: out of range\n    at open (https://editor.unusuallygood.dev/__vscode__/main.js:1:1)"
};
const ITEM = {
	"id": 7,
	"at": NOW - HOUR,
	"kind": "error",
	"ref": "f1f2f3f4",
	"title": "RangeError in the editor",
	"detail": "3 times",
	"closedAt": null,
	"closedBy": null,
	"outcome": null
};
const WINDOW = {
	"since": new Date(NOW - 24 * HOUR).toISOString(),
	"until": new Date(NOW).toISOString()
};

/** The admin API, for the owner: what each page reads, and what the owner's writes change. `did`: each write's form. */
function adminApi() {
	const did: { "revoked"?: FormDataEntryValue; "closed"?: FormDataEntryValue; "maintenance"?: FormDataEntryValue[] } = {};
	const maintenance = {
		"on": false,
		"reason": null,
		"by": null,
		"at": null
	};
	let queue = [ITEM];

	const api = apiStandIn({
		"answers": {
			"GET /admin/me": () => ({
				"user": OWNER,
				"roles": ["owner"],
				"permissions": [
					"maintenance:switch",
					"sessions:revoke",
					"sessions:replay",
					"mail:test",
					"queue:close"
				],
				"maintenance": maintenance,
				"switches": [
					{
						"name": "email",
						"what": "Sign-in by email",
						"detail": "No codes are sent.",
						"paused": null
					}
				]
			}),
			"GET /admin/users": {
				"users": [
					{
						"id": OWNER,
						"githubId": 4242,
						"createdAt": NOW - 90 * HOUR,
						"deletedAt": null,
						"liveSessions": 1,
						"lastSeenAt": NOW
					},
					{
						"id": GUEST,
						"githubId": 4343,
						"createdAt": NOW - 50 * HOUR,
						"deletedAt": null,
						"liveSessions": 1,
						"lastSeenAt": NOW - HOUR
					}
				]
			},
			[`GET /admin/users/${GUEST}`]: {
				"user": { "githubId": 4343, "createdAt": NOW - 50 * HOUR, "deletedAt": null },
				"sessions": [SESSIONS[1]],
				"audit": [AUDIT[0]]
			},
			"GET /admin/sessions": { "sessions": SESSIONS },
			"GET /admin/sessions/5e551022-guest/timeline": {
				"session": {
					"id": "5e551022-guest",
					"user_id": GUEST,
					"client": "editor",
					"label": "Firefox on Linux",
					"method": "github",
					"created_at": NOW - 5 * HOUR,
					"last_used_at": NOW - HOUR,
					"revoked_at": null
				},
				"items": [
					{
						"kind": "request",
						"at": NOW - 4 * HOUR,
						"route": "GET /github/api/user",
						"status": 200,
						"ms": 12,
						"trace": "trace-0"
					},
					{
						"kind": "editor",
						"at": NOW - 3 * HOUR,
						"name": "run started",
						"detail": null
					},
					{
						"kind": "audit",
						"at": NOW - 2 * HOUR,
						"event": "refreshed",
						"reason": null,
						"detail": null,
						"trace": null
					},
					{
						"kind": "error",
						"at": NOW - HOUR,
						"id": "E-ABCD-EFGH",
						"name": "RangeError",
						"route": "/",
						"message": "out of range",
						"trace": "trace-1"
					}
				]
			},
			"POST /admin/sessions/5e551022-guest/revoke": (form) => {
				did.revoked = form.get("confirm");

				return {};
			},
			"GET /admin/audit": { "rows": AUDIT },
			"GET /admin/unusual": {
				"sessions": [
					{
						...SESSIONS[1],
						"score": {
							"mean": 6.4,
							"steps": 20,
							"top": [
								{
									"from": "GET /github/api/user",
									"to": "POST /github/git/push",
									"gap": 1,
									"bits": 9
								}
							],
							"updatedAt": NOW
						},
						"flags": { "auth_refused": 2 }
					}
				]
			},
			"GET /admin/queue": (_form, url) => ({
				"items": url.searchParams.has("closed")
					? [
							{
								...ITEM,
								"closedAt": NOW,
								"closedBy": OWNER,
								"outcome": did.closed ?? null
							}
						]
					: queue
			}),
			"POST /admin/queue/7/close": (form) => {
				did.closed = form.get("outcome");
				queue = [];

				return {};
			},
			"GET /admin/errors": {
				"days": 7,
				"errors": [GROUP]
			},
			"GET /admin/errors/f1f2f3f4": {
				"error": GROUP,
				"occurrences": [OCCURRENCE]
			},
			"GET /admin/errors/occurrence/E-ABCD-EFGH": { "occurrence": OCCURRENCE },
			// (its first column is the second line of packages/editor/shell/main.tsx)
			"GET /admin/errors/maps/abc1234/__vscode__/main.js.map": {
				"version": 3,
				"sources": ["packages/editor/shell/main.tsx"],
				"names": [],
				"mappings": "AACA"
			},
			"GET /admin/mail": {
				"window": { "days": 14, ...WINDOW },
				"days": [
					{
						"day": "2026-12-14",
						"sent": 5,
						"delivered": 4,
						"failed": 1,
						"signedIn": 3,
						"refused": 1
					}
				],
				"refusals": [
					{ "reason": "code wrong", "count": 1 }
				],
				"failures": [
					{ "reason": "bounced", "count": 1 }
				],
				"authentication": [
					{
						"check": "dkim",
						"results": [
							{ "result": "pass", "count": 4 }
						]
					}
				],
				"smoke": [
					{ "at": NOW - HOUR, "passed": true, "reason": "in 9 s" }
				],
				"cloudflare": { "ok": true }
			},
			"GET /admin/inbox": {
				"addresses": ["smoke@example.com"],
				"mail": [
					{
						"id": 1,
						"at": NOW - HOUR,
						"address": "smoke@example.com",
						"sender": "api@example.com",
						"subject": "Your code",
						"size": 2048
					}
				]
			},
			"GET /admin/alerts": {
				"configured": true,
				"delivery": null,
				"alerts": [
					{
						"id": 1,
						"at": NOW - HOUR,
						"subject": "Kill switch on",
						"text": "Turned on",
						"status": "delivered",
						"detail": null
					}
				]
			},
			"GET /admin/traffic": {
				"window": { "name": "24h", ...WINDOW },
				"byHost": [
					{ "host": "api.unusuallygood.dev", "status": 200, "requests": 1200 }
				],
				"paths": [
					{
						"host": "api.unusuallygood.dev",
						"path": "/token",
						"status": 200,
						"requests": 40
					}
				],
				"agents": [
					{ "agent": "Firefox", "requests": 900 }
				],
				"countries": [
					{ "country": "US", "requests": 1000 }
				],
				"hours": [
					{
						"hour": new Date(NOW).toISOString(),
						"host": "api.unusuallygood.dev",
						"requests": 50
					}
				],
				"workers": [
					{
						"script": "editor-api",
						"requests": 1200,
						"errors": 2,
						"subrequests": 80,
						"cpuP50": 900,
						"cpuP99": 4000
					}
				]
			},
			"GET /admin/spend": {
				"budget": 5,
				"warnAt": 2,
				"last24Hours": {
					"total": 0.5,
					"meters": [
						{ "meter": "Requests", "amount": 1200, "dollars": 0.5 }
					]
				},
				"days": [
					{ "date": "2026-12-14", "dollars": 0.4 }
				]
			},
			"GET /admin/architecture": {
				"environment": "production",
				"origin": "https://api.unusuallygood.dev",
				"routes": [
					{ "method": "POST", "path": "/auth/par" }
				],
				"database": [
					{ "table": "users", "rows": 2 }
				],
				"objects": [
					{
						"binding": "GRANTS",
						"class": "Grant",
						"tables": ["grants"],
						"live": 2
					}
				],
				"proxied": [
					{ "base": "api", "call": "GET /user" }
				],
				"clients": ["https://admin.unusuallygood.dev"],
				"calls": {
					"github": { "web": "https://github.com", "api": "https://api.github.com" },
					"analytics": true,
					"alerts": null
				}
			},
			"GET /admin/account": {
				"user": OWNER,
				"githubId": 4242,
				"email": null,
				"password": null,
				"mfa": null,
				"emailMfa": null,
				"passkeys": []
			},
			"POST /admin/maintenance": (form) => {
				did.maintenance = [
					form.get("turn"),
					form.get("reason")
				];
				Object.assign(maintenance, {
					"on": form.get("turn") === "on",
					"reason": form.get("reason"),
					"by": `user:${OWNER}`,
					"at": NOW
				});

				return maintenance;
			}
		}
	});

	return { "api": api, "did": did };
}

let served;

test.beforeAll(async () => {
	served = await serveFolder("packages/admin");
});

test.afterAll(async () => {
	await served?.stop();
});

/** The app, its owner signed in from its Sign in button. */
async function signedIn(page) {
	const { api, did } = adminApi();

	await page.route(`**${TEST_API}/**`, api.handle);
	await page.route("https://api.github.com/user/*", async (route, request) => route.fulfill({
		"json": {
			"login": request.url().endsWith("/4242")
				? "ann"
				: "bea"
		}
	}));
	await page.goto(`${served.url}?api=${TEST_API}`);

	const button = page.locator("wa-button", { "hasText": "Sign in" });
	const out = page.locator("wa-button", { "hasText": "Sign out" });

	// (a window of this tab's keeps the sign-in of the one before)
	await expect(page.locator("wa-button", { "hasText": /^\s*Sign (?:in|out)\s*$/u })).toBeVisible({ "timeout": 120_000 });

	if (await out.isVisible()) {
		await out.click();
	}

	await button.click();
	await expect(page.locator("main")).toContainText("Worth a look, last 24 hours", { "timeout": 60_000 });

	return { "api": api, "did": did };
}

/** A page of the app's, by its address's hash, once it shows `text`. */
async function shows(page, hash, ...text) {
	await page.evaluate((to) => { location.hash = to; }, hash);

	for (const each of text) {
		await expect(page.locator("main")).toContainText(each, { "timeout": 30_000 });
	}
}

test("the owner signs in, and comes back to the page the app is served at", async ({ page }) => {
	const { api } = await signedIn(page);

	expect([
		api.seen.pushed.get("client_id"),
		api.seen.pushed.get("redirect_uri")
	]).toEqual(["admin", served.url]);
	await expect(page.locator("header")).toContainText("ann");
	await expect(page.locator("header wa-badge")).toHaveText("owner");
	expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--wa-color-brand-50").trim())).toBe("#3794ff");
});

test("who's signed up and signed in, what each sign-in did, and one ended", async ({ page }) => {
	const { did } = await signedIn(page);

	await shows(page, "#/users", "ann", "bea");
	await shows(page, `#/users/${GUEST}`, "GitHub user 4343", "Latest audit rows");
	await shows(page, "#/audit", "auth_refused", "state mismatch");
	await shows(page, "#/unusual", "6.4 bits", "auth_refused 2");
	await shows(page, "#/sessions/5e551022-guest", "Timeline", "run started", "E-ABCD-EFGH");
	await shows(page, "#/sessions", "Firefox on Linux");
	await page.locator("td wa-button", { "hasText": "End" }).click();
	await page.locator("wa-dialog wa-button", { "hasText": "End sign-in" }).click();
	await expect(page.locator("td wa-button", { "hasText": "End" })).toHaveCount(0, { "timeout": 30_000 });
	expect(did.revoked).toBe("revoke");
});

test("what went wrong, its stack in the repository's own lines, and its queue item closed with what was done", async ({ page }) => {
	const { did } = await signedIn(page);

	await shows(page, "#/errors", "RangeError");
	await shows(page, "#/errors/f1f2f3f4", "E-ABCD-EFGH");
	await shows(page, "#/errors/E-ABCD-EFGH", "Just before", "packages/editor/shell/main.tsx:2:1");
	await shows(page, "#/queue", "RangeError in the editor");
	await page.locator("main wa-input input").fill("Fixed the range");
	await page.locator("main wa-button", { "hasText": "Close" }).click();
	await shows(page, "#/queue", "Nothing open");
	expect(did.closed).toBe("Fixed the range");
	await shows(page, "#/queue?closed=1", "Fixed the range");
});

test("mail, traffic and cost, the architecture from the Workers' own configs, and your account", async ({ page }) => {
	await signedIn(page);
	await shows(page, "#/mail", "Codes sent", "Kill switch on", "Your code");
	await shows(page, "#/traffic", "editor-api", "$0.50");
	await shows(page, "#/architecture", "drawn from its code", "packages/api/wrangler.jsonc", "POST /auth/par");
	await expect(page.locator("box-diagram")).toContainText("Durable Object, ");
	await expect(page.locator("box-diagram")).toContainText("D1, ");
	await shows(page, "#/account", "Ways to sign in", "Two-factor", "ann");
});

test("the API taken down with a reason, said on every page, and brought back", async ({ page }) => {
	const { did } = await signedIn(page);

	await page.locator("wa-button", { "hasText": "Turn on…" }).click();
	await page.locator("confirm-inline input").fill("a bad deploy");
	await page.locator("wa-button", { "hasText": "Take the API down" }).click();
	await expect(page.locator("main")).toContainText("a bad deploy; turned on by the owner", { "timeout": 60_000 });
	expect(did.maintenance).toEqual(["on", "a bad deploy"]);
	await page.locator("wa-button", { "hasText": "Turn it off" }).click();
	await expect(page.locator("wa-button", { "hasText": "Turn on…" })).toBeVisible({ "timeout": 60_000 });
	expect(did.maintenance[0]).toBe("off");
});
