import type { Context } from "hono";
import type { AppEnv, Bindings } from "./env";
import { createMiddleware } from "hono/factory";
import { audit, NOWHERE } from "./audit";
import { tellOwner } from "./mail";

/**
 * The kill switch (README.md, O1): a row of D1's switches, read at most every 10 seconds per isolate, so turning it
 * on reaches every request within seconds, costs one read per isolate per 10 seconds, and needs no deploy. On, the
 * API answers "Down for maintenance" before doing anything else, except what the owner needs to look and turn it off:
 * the admin app's sign-in by GitHub or a passkey, and /admin/* for the owner role (src/admin.ts).
 *
 * The narrower switches (SWITCHES, below) are rows beside it: one part of the API paused rather than all of it.
 *
 * Whoever flips it (the owner from the admin app, the cost guard, the tripwire, or `npm run maintenance` through
 * wrangler), the row records who and why, unnoticed; the first Worker to read it notices, once (a conditional update),
 * and audits the flip and emails the owner. So every flip is recorded the same way, however it was made.
 */

export interface Maintenance { "on": boolean; "reason": string | null; "by": string | null; "at": number | null }

const TTL = 10_000;

// What the public is told. The reason is the owner's (the admin app shows it), not everyone's.
const DOWN = "Down for maintenance";

// The kill switch's row among the switches: not one of SWITCHES, so the admin app's switches can't flip it.
const KILL = "maintenance";

// Each narrower switch: what it pauses, in the admin app's words, and what the public is told while it's paused.
export const SWITCHES = {
	"sign-ups": { "what": "New accounts", "detail": "A first sign-in that would make an account is refused, by email or GitHub. Existing accounts sign in as usual.", "public": "New accounts are paused for now. If you already have one, sign in with it." },
	"email-codes": { "what": "Emailed codes", "detail": "No code is emailed: signing in or resetting a password by email, linking an email, two-factor by email. The sign-in page stops offering email.", "public": "Emailed codes are paused for now. Sign in another way, or try again later." },
	"github-proxy": { "what": "The GitHub proxy", "detail": "GitHub calls and cloning through the API are refused; the editor goes to GitHub directly instead, public repositories only.", "public": "Reaching GitHub through the API is paused for now." },
	"site-proxy": { "what": "Programs' fetches", "detail": "A program's fetch to a site that doesn't let a page read it is refused; one that does is still reached directly.", "public": "Reaching other sites through the API is paused for now." }
} as const;

export type Switch = keyof typeof SWITCHES;

export const isSwitch = (name: string): name is Switch => Object.hasOwn(SWITCHES, name);

export interface Paused { "reason": string | null; "by": string | null; "at": number }

interface Row { "name": string; "paused": number; "reason": string | null; "by": string | null; "at": number; "noticed": number }

let cached: { "rows": Row[]; "until": number } | undefined;

// A flip just made: audited and the owner emailed, by the one reader whose conditional update marks it noticed. The
// kill switch's is `maintenance_on` or `maintenance_off`, with why; a narrower one's `switch_paused` or
// `switch_resumed`, with its name.
async function notice(env: Bindings, row: Row): Promise<void> {
	const marked = await env.DB.prepare("UPDATE switches SET noticed = 1 WHERE name = ? AND noticed = 0 AND at = ?").bind(row.name, row.at).run();

	if (marked.meta.changes !== 1) {
		return;
	}

	const user = row.by?.startsWith("user:") === true ? row.by.slice("user:".length) : undefined;
	const on = row.paused === 1;
	const by = `by ${row.by ?? "unknown"}`;
	const why = `Why: ${row.reason ?? "no reason given"}`;

	if (row.name === KILL) {
		await audit(env, on ? "maintenance_on" : "maintenance_off", user === undefined ? {} : { "userId": user }, NOWHERE, { "reason": row.reason ?? undefined, "detail": by });
		await tellOwner(env, on ? "The API is down for maintenance" : "The API is back up", [
			on ? "The kill switch is on: the API answers \"Down for maintenance\" to everything but your sign-in to the admin app." : "The kill switch is off: the API answers as usual.",
			why,
			`By: ${row.by ?? "unknown"}`,
			on ? "Turn it off from the admin app, or: npm run maintenance -- off --env <environment> (in packages/api)." : ""
		].filter((line) => line !== "").join("\n"));

		return;
	}

	const { what, detail } = SWITCHES[row.name as Switch];

	await audit(env, on ? "switch_paused" : "switch_resumed", user === undefined ? {} : { "userId": user }, NOWHERE, { "reason": row.name, "detail": `${by}${row.reason === null ? "" : ` · ${row.reason}`}` });
	await tellOwner(env, `${on ? "Paused" : "Resumed"}: ${what}`, [
		on ? detail : `${what}: as usual again.`,
		why,
		`By: ${row.by ?? "unknown"}`,
		on ? "Resume it from the admin app's Overview." : ""
	].filter((line) => line !== "").join("\n"));
}

// Every switch's row, as of at most 10 seconds ago; flips not yet noticed are noticed now. Unreadable (D1 itself down,
// say): none, logged. A switch that can't be read mustn't turn every request into an error; what it protects needs D1
// too.
async function rows(env: Bindings): Promise<Row[]> {
	const now = Date.now();

	if (cached !== undefined && cached.until > now) {
		return cached.rows;
	}

	const read = await env.DB.prepare("SELECT name, paused, reason, by, at, noticed FROM switches").all<Row>().then((all) => all.results, async (error: unknown) => {
		const { log } = await import("./log");

		log.error("switches unreadable", { "error": error instanceof Error ? error.message : String(error) });

		return [];
	});

	cached = { "rows": read, "until": now + TTL };

	for (const row of read) {
		if (row.noticed === 0 && (row.name === KILL || isSwitch(row.name))) {
			await notice(env, row);
		}
	}

	return read;
}

// Flip a switch: `by` is who or what ("user:<id>", "cost guard", "tripwire"). Noticed (audited, the owner emailed) at
// once here, and seen by every other isolate within 10 seconds.
async function flip(env: Bindings, name: Switch | typeof KILL, on: boolean, reason: string | null, by: string): Promise<void> {
	await env.DB.prepare("INSERT INTO switches (name, paused, reason, by, at, noticed) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT (name) DO UPDATE SET paused = excluded.paused, reason = excluded.reason, by = excluded.by, at = excluded.at, noticed = 0").bind(name, on ? 1 : 0, reason, by, Date.now()).run();
	cached = undefined;
}

// The kill switch (README.md, O1): on, the API answers "Down for maintenance" to all but the owner's way back in.
export async function maintenance(env: Bindings): Promise<Maintenance> {
	const row = (await rows(env)).find((each) => each.name === KILL);

	return row === undefined
		? { "on": false, "reason": null, "by": null, "at": null }
		: { "on": row.paused === 1, "reason": row.reason, "by": row.by, "at": row.at };
}

export async function setMaintenance(env: Bindings, on: boolean, reason: string | null, by: string): Promise<Maintenance> {
	await flip(env, KILL, on, reason, by);

	return maintenance(env);
}

// The narrower switches paused (README.md, O8): one part of the API, not all of it, for the likeliest bad days.
export async function switches(env: Bindings): Promise<Partial<Record<Switch, Paused>>> {
	const paused: Partial<Record<Switch, Paused>> = {};

	for (const row of await rows(env)) {
		if (row.paused === 1 && isSwitch(row.name)) {
			paused[row.name] = { "reason": row.reason, "by": row.by, "at": row.at };
		}
	}

	return paused;
}

// Whether `name` is paused now.
export const isPaused = async (env: Bindings, name: Switch): Promise<boolean> => (await switches(env))[name] !== undefined;

export async function setSwitch(env: Bindings, name: Switch, paused: boolean, reason: string | null, by: string): Promise<Partial<Record<Switch, Paused>>> {
	await flip(env, name, paused, reason, by);

	return switches(env);
}

/** The answer while a switch is paused: 503, what the public is told, try again in five minutes. */
function paused(context: Context<AppEnv>, name: Switch): Response {
	context.get("span").info("request refused", { "reason": `paused: ${name}` });
	context.header("retry-after", "300");
	context.header("cache-control", "no-store");

	return context.json({ "error": "paused", "switch": name, "reason": SWITCHES[name].public }, 503);
}

/** A route that a switch pauses (the GitHub proxy's). */
export const pausable = (name: Switch) => createMiddleware<AppEnv>(async (context, next) => {
	if (await isPaused(context.env, name)) {
		return paused(context, name);
	}

	return next();
});

/** The answer while it's on: 503, the public reason, try again in five minutes. */
export function down(context: Context<AppEnv>): Response {
	context.header("retry-after", "300");
	context.header("cache-control", "no-store");

	return context.json({ "error": "maintenance", "reason": DOWN }, 503);
}

/** The routes the owner's way back in needs: reading our keys and metadata, the admin client's sign-in (the attempt
 *  routes serve only attempts opened for it while the switch is on), signing out, the switch's own status, and /admin/*
 *  (which lets only the owner role through, src/admin.ts). */
const OPEN = new Set(["/health", "/status", "/auth/attempt", "/auth/github", "/auth/github/callback", "/auth/passkey/options", "/auth/passkey", "/revoke"]);

async function ownersWay(context: Context<AppEnv>): Promise<boolean> {
	const path = new URL(context.req.url).pathname;

	if (OPEN.has(path) || path.startsWith("/.well-known/") || path === "/admin" || path.startsWith("/admin/")) {
		return true;
	}

	// Starting a sign-in, and the token endpoint: the admin client's only.
	if (path === "/auth/start") {
		return context.req.query("client_id") === "admin";
	}

	if ((path === "/auth/par" || path === "/token") && context.req.method === "POST") {
		return (await context.req.parseBody())["client_id"] === "admin";
	}

	return false;
}

/** Before anything else: while the switch is on, everything but the owner's way back in is down. */
export const maintenanceGate = createMiddleware<AppEnv>(async (context, next) => {
	if ((await maintenance(context.env)).on && !await ownersWay(context)) {
		context.get("span").info("request refused", { "reason": "maintenance" });

		return down(context);
	}

	return next();
});
