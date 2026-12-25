import type { Span } from "@brianjenkins94/util/logger";
import type { Grant } from "./grant";

/** The Worker's bindings: vars and bindings from wrangler.jsonc, secrets from `wrangler secret put`. */
export interface Bindings {
	/** Which deployment this is (`local`, `dev`, `production`): which of each client's pages apply (src/clients.ts). */
	"ENVIRONMENT": string;
	/** The platform owners (src/rbac.ts): GitHub user ids, not secret. Only a commit makes one. */
	"OWNERS": number[];
	/** Those who may look but not change anything (src/rbac.ts, `viewer`): GitHub user ids, as OWNERS. */
	"VIEWERS"?: number[];
	/** Only in tests: where GitHub's web and API are, instead of github.com and api.github.com. */
	"GITHUB_ORIGIN"?: string;
	"GITHUB_API"?: string;
	/** Only in tests: a site's origin src/sites.ts reaches though it's at localhost. */
	"SITE"?: string;
	/** A private JWK with `alg` and `kid`: what access tokens are signed with. */
	"SIGNING_JWK": string;
	/** The secret DPoP nonces are an HMAC under. */
	"NONCE_KEY": string;
	/** 32 random bytes, base64url: the key GitHub's tokens are sealed under in a Grant. */
	"TOKEN_KEK": string;
	/** The secret the audit log's IP hashes are keyed by (with the date). */
	"AUDIT_KEY": string;
	/** The GitHub App's client id (not secret), and its secret. */
	"GITHUB_CLIENT_ID": string;
	"GITHUB_CLIENT_SECRET": string;
	/** The key the sign-in's state is sealed under on its way through GitHub. */
	"STATE_KEY": string;
	/** Cloudflare's analytics (src/traffic.ts): a read-only token (a secret), and which account and zone to ask about. */
	"ANALYTICS_TOKEN"?: string;
	"ANALYTICS_ACCOUNT": string;
	"ANALYTICS_ZONE": string;
	/** Only in tests: where Cloudflare's API is, instead of api.cloudflare.com. */
	"CLOUDFLARE_API"?: string;
	/** Where alerts go (audit.ts): a webhook URL, a secret; without one, nothing is sent and the audit log is the record. */
	"ALERT_WEBHOOK"?: string;
	/** The owner's address (a secret, so it isn't in the repo): where the kill switch, the cost guard and the tripwire
	 *  email (src/mail.ts, `tellOwner`; README.md, O1). Without it they're logged only. */
	"ALERT_EMAIL"?: string;
	/** The deployed commit (`wrangler deploy --var RELEASE:…`, cd.yml and production.yml): errors say which release. */
	"RELEASE"?: string;
	/** Email (src/mail.ts, README.md, C2): Cloudflare Email Service's `send_email` binding where it's set up; in the harness
	 *  and the tests, an outbox stand-in's URL instead. Codes are an HMAC under CODE_KEY (a secret). Without either, or
	 *  without the key, email sign-in says it isn't set up. */
	"EMAIL"?: { "send": (message: { "from": string | { "email": string; "name": string }; "to": string; "subject": string; "text": string; "html": string }) => Promise<{ "messageId": string }> };
	"EMAIL_OUTBOX"?: string;
	"CODE_KEY"?: string;
	/** 32 random bytes, base64url: the key authenticator-app secrets are sealed under (src/mfa.ts, C5), a key of their own. */
	"TOTP_KEK"?: string;
	/** Only in tests: where Have I Been Pwned's range API is (src/password.ts), instead of api.pwnedpasswords.com. */
	"PWNED_API"?: string;
	/** Our own addresses on the zone (src/inbox.ts), comma-separated: Email Routing sends their mail to the `email`
	 *  handler, and the smoke test (src/smoke.ts) signs in with the first. */
	"INBOX"?: string;
	/** Rate limits (wrangler.jsonc `ratelimits`, src/limits.ts): sign-in by IP, the token endpoint by IP and by grant, the
	 *  proxy by user — and one alert a minute per event and subject. */
	"SIGN_IN_BY_IP": RateLimit;
	"TOKEN_BY_IP": RateLimit;
	"TOKEN_BY_GRANT": RateLimit;
	"PROXY_BY_USER": RateLimit;
	/** A program's fetches (src/sites.ts), by user, apart from the proxy's so a program can't use up the editor's own. */
	"SITES_BY_USER": RateLimit;
	"ALERTS": RateLimit;
	/** The editor's error reports, by IP (src/session-events.ts): ten a minute. */
	"ERRORS_BY_IP": RateLimit;
	"DB": D1Database;
	/** The audit log's write-once copies (audit-copies.ts), in a bucket whose lock rules keep each as long as D1 keeps its row. */
	"AUDIT_COPIES": R2Bucket;
	/** The editor's source maps, by release (README.md O7): one bucket for dev and production, a release being a commit. */
	"SOURCE_MAPS": R2Bucket;
	"GRANTS": DurableObjectNamespace<Grant>;
	/** Sign-ins in progress (src/attempt.ts), one per pushed authorization request. */
	"ATTEMPTS": DurableObjectNamespace<import("./attempt").Attempt>;
}

/** Hono's environment: the bindings, and what middleware leaves for the routes after it. */
export interface AppEnv {
	"Bindings": Bindings;
	"Variables": { "span": Span; "user": string; "grant": string; "client": string; "roles"?: import("./rbac").Role[] };
}
