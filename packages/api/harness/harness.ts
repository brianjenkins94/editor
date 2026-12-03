/**
 * `npm run harness` (README.md, C0): the API, run locally in Wrangler's test harness, with a page beside it showing
 * everything it stores, live, and what each step of a flow wrote. Modeled on sms-reference-app's debug harness.
 *
 *   http://localhost:8787/__harness              the page: an app in an iframe (?app=, default the admin app on
 *                                                5174), and the stored state with its changes
 *   http://localhost:8787/__harness/state        the same as JSON, with the outbox
 *   http://localhost:8787/__harness/outbox       the email stand-in (src/mail.ts, EMAIL_OUTBOX): the Worker POSTs what it
 *                                                sends here, and the page shows it, codes and links included
 *   http://localhost:8787/…                      everything else is the API itself
 *
 * It listens on 8787 because that's the dev GitHub App's local callback (packages/api/README.md, A0), and passes every
 * other request to the Worker as it came, so the issuer and redirect URIs are the local ones in wrangler.jsonc.
 * Secrets are made fresh each run, except GITHUB_CLIENT_SECRET, read from `.dev.vars` (gitignored) if it's there. With
 * it, signing in goes to the real GitHub (the dev GitHub App); without it, to a stand-in on 8786 (github.ts) whose
 * authorize page asks who to be: you, the owner, or someone new. State lives in memory: a restart starts empty.
 */
import type { Changes, Snapshot } from "./state.ts";
import { createServer } from "node:http";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { proxy } from "@brianjenkins94/util/proxy";
import { base64url, exportJWK, generateKeyPair } from "jose";
import { createTestHarness } from "wrangler";
import { githubStandIn } from "./github.ts";
import { diff, snapshot } from "./state.ts";

const PORT = Number(process.env["PORT"] ?? 8787);
const root = path.join(import.meta.dirname, "..");
const random = (): string => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

/** `.dev.vars`' KEY=VALUE lines, for the GitHub client secret: none with HARNESS_STAND_IN, as a test runs it. */
function devVars(): Record<string, string> {
	if (process.env["HARNESS_STAND_IN"] !== undefined) {
		return {};
	}

	try {
		return Object.fromEntries(fs.readFileSync(path.join(root, ".dev.vars"), { "encoding": "utf-8" }).split("\n").map((line) => /^(\w+)\s*=\s*"?(.*?)"?\s*$/u.exec(line)).filter((match) => match !== null).map((match) => [match[1], match[2]]));
	} catch {
		return {};
	}
}

const secrets = {
	"SIGNING_JWK": JSON.stringify({
		...await exportJWK((await generateKeyPair("ES256", { "extractable": true })).privateKey),
		"alg": "ES256",
		"kid": "harness"
	}),
	"NONCE_KEY": random(),
	"TOKEN_KEK": random(),
	"AUDIT_KEY": random(),
	"STATE_KEY": random(),
	"CODE_KEY": random(),
	"TOTP_KEK": random(),
	"GITHUB_CLIENT_SECRET": devVars()["GITHUB_CLIENT_SECRET"] ?? "the stand-in takes any",
	// Cloudflare's read-only analytics (src/traffic.ts), for the admin app's Traffic page: real data, from `.dev.vars`.
	...devVars()["ANALYTICS_TOKEN"] === undefined
		? {}
		: { "ANALYTICS_TOKEN": devVars()["ANALYTICS_TOKEN"] }
};
const standIn = devVars()["GITHUB_CLIENT_SECRET"] === undefined
	? await githubStandIn(8786, { "id": 9398474, "login": "brianjenkins94" })
	: undefined;
const vars = {
	"EMAIL_OUTBOX": `http://localhost:${PORT}/__harness/outbox`,
	...standIn === undefined
		? {}
		: { "GITHUB_ORIGIN": standIn, "GITHUB_API": standIn }
};
const harness = createTestHarness({
	"root": root,
	"workers": [
		{ "configPath": "wrangler.jsonc", "secrets": secrets, "vars": vars }
	]
});

await harness.listen();
await harness.getWorker().applyD1Migrations("DB");

let last: Snapshot = {};
const log: { "at": string; "changes": Changes }[] = [];

/** What the Worker emailed (newest first): nothing leaves the machine. */
const outbox: { "at": string; "to": string; "subject": string; "text": string }[] = [];

/** The state now, and every change since the harness started (newest first), each found by comparing with the last read. */
async function state(): Promise<{ "state": Snapshot; "log": typeof log; "outbox": typeof outbox }> {
	const now = await snapshot(harness);
	const changes = diff(last, now);

	if (Object.keys(changes).length > 0) {
		log.unshift({
			"at": new Date().toISOString(),
			"changes": changes
		});
		log.length = Math.min(log.length, 200);
	}

	last = now;

	return { "state": now, "log": log, "outbox": outbox };
}

createServer(async (request, response) => {
	const url = new URL(request.url ?? "/", `http://localhost:${PORT}`);

	try {
		if (url.pathname === "/__harness" || url.pathname === "/__harness/") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
			response.end(fs.readFileSync(new URL("page.html", import.meta.url), { "encoding": "utf-8" }));

			return;
		}

		if (url.pathname === "/__harness/outbox" && request.method === "POST") {
			let body = "";

			for await (const chunk of request) {
				body += chunk;
			}

			const mail = JSON.parse(body) as { "to": string; "subject": string; "text": string };

			outbox.unshift({
				"at": new Date().toISOString(),
				"to": mail.to,
				"subject": mail.subject,
				"text": mail.text
			});
			response.writeHead(202).end();

			return;
		}

		if (url.pathname === "/__harness/state") {
			response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
			response.end(JSON.stringify(await state()));

			return;
		}

		// The API, as the request came (util/proxy): same URL, so the Worker's issuer is this origin; headers and body
		// streamed through; redirects (GitHub's, the sign-in's) handed back as they are; and the client's address as
		// Cloudflare would give it.
		// The harness's fetch is Wrangler's own undici, which won't take Node's Request: it gets the request's parts.
		await proxy(request, response, {
			"fetch": async (forwarded) => harness.fetch(forwarded.url, {
				"method": forwarded.method,
				"headers": [...forwarded.headers],
				"body": forwarded.body ?? undefined,
				"redirect": forwarded.redirect,
				"duplex": "half"
			} as never) as unknown as Promise<Response>,
			"to": url.href,
			"headers": { "cf-connecting-ip": request.socket.remoteAddress ?? "127.0.0.1" },
			"redirect": "manual"
		});
	} catch (error) {
		response.writeHead(500, { "content-type": "text/plain" });
		response.end(error instanceof Error
			? error.message
			: String(error));
	}
}).listen(PORT, () => {
	process.stdout.write(`API on http://localhost:${PORT}/ · harness at http://localhost:${PORT}/__harness · GitHub: ${standIn ?? "the real one (dev GitHub App)"}\n`);
});
