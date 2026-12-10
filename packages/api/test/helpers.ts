import type { createTestHarness } from "wrangler";
import assert from "node:assert/strict";
import { accessTokenHash as s256 } from "@brianjenkins94/util/auth/dpop";
import { base64url, calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from "jose";
import { BROWSER } from "./browser";

// What the tests that sign in through the API's own pages share: a browser (from an IP of its own each request, so the
// per-IP limits never meet), an app (its DPoP key, PKCE, the pushed request, the access token once it has one), and
// the shortcuts to a signed-in app by email or GitHub. Each test file keeps its own harness, secrets and stand-ins
// (GitHub's, the outbox, Have I Been Pwned), and hands them here.

type Harness = ReturnType<typeof createTestHarness>;

export type Answer = Awaited<ReturnType<Harness["fetch"]>>;

// Each client's local page (src/clients.ts).
export const PAGES = { "editor": "http://localhost:5173/", "admin": "http://localhost:5174/" } as const;

export type Client = keyof typeof PAGES;

// A new address, nobody's yet.
export const someone = (): string => `someone-${crypto.randomUUID().slice(0, 8)}@example.com`;

// The code in the latest email to `address` (in its subject).
export function codeFor(outbox: { "to": string; "subject": string }[], address: string): string {
	const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/u.exec(outbox.findLast((message) => message.to === address)?.subject ?? "")?.[1];

	assert.ok(code !== undefined, `a code was sent to ${address}`);

	return code;
}

// What a request from a key holder carries: a form, JSON or a body as it is; its access token; headers of its own, and
// the ones it leaves out.
export interface Sending { "form"?: Record<string, string>; "json"?: unknown; "body"?: string; "accessToken"?: string; "headers"?: Record<string, string>; "without"?: string[] }

// A client with a DPoP key of its own, sending `headers` (a browser's by default), each request from an IP of its own
// unless it names one. A request turned away for want of a nonce is sent again with the one the answer gave.
export async function keyHolder(server: Harness, at: (path: string) => string, headers: Record<string, string> = BROWSER) {
	const { privateKey, publicKey } = await generateKeyPair("ES256");
	const jwk = await exportJWK(publicKey);
	let nonce: string | undefined;

	const proof = async (method: string, url: string, claims: Record<string, unknown> = {}): Promise<string> => new SignJWT({
		"htm": method,
		"htu": url,
		"jti": crypto.randomUUID(),
		"iat": Math.floor(Date.now() / 1000),
		...nonce === undefined
			? {}
			: { "nonce": nonce },
		...claims
	}).setProtectedHeader({ "typ": "dpop+jwt", "alg": "ES256", "jwk": jwk }).sign(privateKey);

	async function send(method: string, path: string, { form, json, body, accessToken, "headers": extra = {}, without = [] }: Sending = {}): Promise<Answer> {
		for (let attempt = 0; ; attempt += 1) {
			const sent: Record<string, string> = {
				"cf-connecting-ip": `198.51.100.${Math.floor(Math.random() * 254) + 1}`,
				...headers,
				"dpop": await proof(method, at(path), accessToken === undefined
					? {}
					: { "ath": await s256(accessToken) }),
				...accessToken === undefined
					? {}
					: { "authorization": `DPoP ${accessToken}` },
				...form === undefined
					? {}
					: { "content-type": "application/x-www-form-urlencoded" },
				...json === undefined
					? {}
					: { "content-type": "application/json" },
				...extra
			};

			for (const name of without) {
				delete sent[name];
			}

			const response = await server.fetch(at(path), {
				"method": method,
				"redirect": "manual",
				"headers": sent,
				"body": bodyOf(form, json, body)
			});

			nonce = response.headers.get("dpop-nonce") ?? nonce;

			if (attempt === 0 && (response.status === 400 || response.status === 401) && (await response.clone().json().catch(() => ({})) as { "error"?: string }).error === "use_dpop_nonce") {
				continue;
			}

			return response;
		}
	}

	return {
		"jkt": await calculateJwkThumbprint(jwk),
		"proof": proof,
		"send": send
	};
}

// (a form, JSON or a body as it is, whichever was given)
function bodyOf(form: Record<string, string> | undefined, json: unknown, body: string | undefined): string | undefined {
	if (form !== undefined) {
		return new URLSearchParams(form).toString();
	}

	return json === undefined
		? body
		: JSON.stringify(json);
}

export type KeyHolder = Awaited<ReturnType<typeof keyHolder>>;

// The Worker's grants, as a test reaches them: a sign-in begun on one, as GitHub's callback begins it.
export interface Grants { "GRANTS": { "newUniqueId": () => DurableObjectId; "get": (id: DurableObjectId) => { "begin": (options: unknown) => Promise<{ "code": string }> } } }

// A sign-in as GitHub user `githubId` begun for `holder`'s key, without the GitHub round trip: the code to redeem and
// its verifier, the grant's id, and the GitHub tokens it holds.
export async function begun(env: Grants, holder: KeyHolder, { githubId, client, label, github = { "accessToken": `ghu_${crypto.randomUUID()}`, "expiresAt": Date.now() + 3_600_000 } }: { "githubId": number; "client"?: string; "label"?: string; "github"?: { "accessToken": string; "expiresAt": number } }) {
	const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
	const id = env.GRANTS.newUniqueId();
	const refreshToken = `ghr_${crypto.randomUUID()}`;
	const { code } = await env.GRANTS.get(id).begin({
		...client === undefined
			? {}
			: { "client": client },
		"githubId": githubId,
		"github": {
			...github,
			"refreshToken": refreshToken,
			"refreshExpiresAt": Date.now() + 1e10
		},
		"codeChallenge": await s256(verifier),
		"jkt": holder.jkt,
		"from": { "country": null, "ipHash": null, "traceId": null },
		...label === undefined
			? {}
			: { "label": label }
	});

	return {
		"code": code,
		"verifier": verifier,
		"grantId": id.toString(),
		"githubToken": github.accessToken,
		"githubRefreshToken": refreshToken
	};
}

// That sign-in redeemed at /token: its tokens, with the grant's id and its GitHub tokens.
export async function granted(env: Grants, holder: KeyHolder, options: Parameters<typeof begun>[2]) {
	const client = options.client ?? "editor";
	const { code, verifier, grantId, githubToken, githubRefreshToken } = await begun(env, holder, options);
	const response = await holder.send("POST", "/token", {
		"form": {
			"grant_type": "authorization_code",
			"code": code,
			"code_verifier": verifier,
			"client_id": client
		}
	});

	assert.equal(response.status, 200, await response.clone().text());

	const tokens = await response.json() as { "access_token": string; "refresh_token": string };

	return {
		"accessToken": tokens.access_token,
		"refreshToken": tokens.refresh_token,
		"grantId": grantId,
		"githubToken": githubToken,
		"githubRefreshToken": githubRefreshToken
	};
}

// The browser and apps for `server`, once it listens at `base()`; `outbox` the email stand-in's, `github` the GitHub
// stand-in's next answer (whose account the user said yes as), `db` the Worker's D1, when the file has them.
export function testBrowser(server: Harness, base: () => URL, { outbox = [], github = { "id": 0 }, db }: { "outbox"?: { "to": string; "subject": string }[]; "github"?: { "id": number }; "db"?: () => D1Database } = {}) {
	const at = (path: string): string => new URL(path, base()).href;

	const browse = async (url: string, { cookie, ...init }: { "method"?: string; "headers"?: Record<string, string>; "body"?: string; "cookie"?: string } = {}): Promise<Answer> => server.fetch(url, {
		...init,
		"redirect": "manual",
		"headers": {
			"cf-connecting-ip": `198.51.100.${Math.floor(Math.random() * 254) + 1}`,
			...BROWSER,
			...cookie === undefined
				? {}
				: { "cookie": cookie },
			...init.headers
		}
	});

	// A form POST from our own pages, in the browser holding `cookie`.
	const form = async (path: string, cookie: string | undefined, fields: Record<string, string>): Promise<Answer> => browse(at(path), {
		"method": "POST",
		"headers": { "content-type": "application/x-www-form-urlencoded" },
		"body": new URLSearchParams(fields).toString(),
		...cookie === undefined
			? {}
			: { "cookie": cookie }
	});

	// An app: its sign-in pushed and opened in a browser (the cookie), with a state of its own; `call` sends a request
	// with its key's proof (and the access token once `redeem` has it); `prefix` is where its account routes are, `page`
	// its redirect page.
	async function app(client: Client = "admin") {
		const page = PAGES[client];
		const holder = await keyHolder(server, at);
		const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
		let token: string | undefined;
		const call = async (method: string, path: string, fields?: Record<string, string>, json?: unknown): Promise<Answer> => holder.send(method, path, {
			"form": fields,
			"json": json,
			"accessToken": token
		});

		const state = crypto.randomUUID();
		const challenge = await s256(verifier);
		const { request_uri } = await (await call("POST", "/auth/par", {
			"client_id": client,
			"response_type": "code",
			"redirect_uri": page,
			"state": state,
			"code_challenge": challenge,
			"code_challenge_method": "S256"
		})).json() as { "request_uri": string };
		const opened = await browse(`${at("/auth/start")}?${new URLSearchParams({ "client_id": client, "request_uri": request_uri })}`);

		return {
			"cookie": (opened.headers.get("set-cookie") ?? "").split(";")[0],
			"prefix": client === "editor"
				? ""
				: "/admin",
			"page": page,
			"state": state,
			"redeem": async (code: string): Promise<string> => {
				token = (await (await call("POST", "/token", {
					"grant_type": "authorization_code",
					"code": code,
					"code_verifier": verifier,
					"client_id": client
				})).json() as { "access_token": string }).access_token;

				return token;
			},
			"call": call
		};
	}

	type App = Awaited<ReturnType<typeof app>>;

	// As the throttle on emailed codes can tell, a minute later (it counts the address's `email_code_sent` rows).
	const aMinuteLater = async (): Promise<void> => {
		await db?.().prepare("UPDATE audit SET at = at - 61000 WHERE event = 'email_code_sent'").run();
	};

	// Signed in by an emailed code to `address` (a new account if it's nobody's), in `signedIn` or a new app; then a
	// minute later, so the next code to the same address can be sent.
	async function byEmail(address: string, signedIn?: App | Client): Promise<App> {
		const signingIn = typeof signedIn === "object"
			? signedIn
			: await app(signedIn ?? "editor");

		// (its answer checked here: a code refused — throttled, paused — is why, where the missing email only said it wasn't sent)
		const sent = await form("/auth/email", signingIn.cookie, { "address": address });

		assert.equal(sent.status, 200, `sending a code to ${address}: ${await sent.clone().text()}`);

		const { location } = await (await form("/auth/email/verify", signingIn.cookie, {
			"code": codeFor(outbox, address)
		})).json() as { "location": string };

		await signingIn.redeem(new URL(location).searchParams.get("code"));
		await aMinuteLater();

		return signingIn;
	}

	// Signed in with GitHub, as `id`, through the sign-in page and the GitHub stand-in.
	async function byGitHub(id: number, client: Client = "editor"): Promise<App> {
		const signingIn = await app(client);
		const toGitHub = new URL((await browse(at("/auth/github"), { "cookie": signingIn.cookie })).headers.get("location"));

		github.id = id;

		const landing = new URL((await browse(`${at("/auth/github/callback")}?${new URLSearchParams({
			"code": "github-code",
			"state": toGitHub.searchParams.get("state")
		})}`, { "cookie": signingIn.cookie })).headers.get("location"));

		await signingIn.redeem(landing.searchParams.get("code"));

		return signingIn;
	}

	return {
		"at": at,
		"browse": browse,
		"form": form,
		"app": app,
		"aMinuteLater": aMinuteLater,
		"byEmail": byEmail,
		"byGitHub": byGitHub,
		"codeFor": (address: string) => codeFor(outbox, address)
	};
}

export type App = Awaited<ReturnType<ReturnType<typeof testBrowser>["app"]>>;
