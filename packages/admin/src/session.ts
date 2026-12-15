/**
 * The admin app's sign-in (packages/api/README.md, "Admin sessions are separate from editor sessions"): util/auth/client as the
 * `admin` OAuth client, pushing its request first (PAR) and signing in through the API's own sign-in page. Its tokens
 * reach only /admin/*.
 */
import { createClient } from "@brianjenkins94/util/auth/client";

const TEST_API = "/__test-api";

// Whether a test has the API: `?api=/__test-api` on localhost, kept for the tab past the sign-in's round trip, as the
// editor's own does (packages/editor/shell/session.ts).
function underTest(): boolean {
	if (location.hostname !== "localhost") {
		return false;
	}

	if (new URLSearchParams(location.search).get("api") === TEST_API) {
		sessionStorage.setItem("admin:api", TEST_API);
	}

	return sessionStorage.getItem("admin:api") === TEST_API;
}

function apiAddress(): string {
	if (location.hostname === "admin.unusuallygood.dev") {
		return "https://api.unusuallygood.dev";
	}

	// (the harness's, `npm run harness` in packages/api, unless VITE_API says otherwise: the dev deployment, say)
	return underTest() ? `${location.origin}${TEST_API}` : (import.meta.env["VITE_API"] as string | undefined) ?? "http://localhost:8787";
}

export const API = apiAddress();

/** Dispatched when the session ends under the app (revoked, or refused a refresh): it shows the sign-in again. */
export const SIGNED_OUT = "admin:signedOut";

export const session = createClient({ "api": API, "clientId": "admin", "redirectUri": () => new URL(".", location.href).href, "par": true, "tokensKey": "admin:session", "pendingKey": "admin:signIn", "database": "admin-session", "signedOutEvent": SIGNED_OUT });

/** A read from the admin API. */
export const get = async <T>(path: string): Promise<T> => session.json<T>(`/admin${path}`);

/** A write to the admin API: a form POSTed. */
export const post = async <T>(path: string, form: Record<string, string>): Promise<T> => session.json<T>(`/admin${path}`, form);

/** A write whose refusal the page shows: the answer's status and body either way (a refusal's `reason` says what's wrong). */
export async function submit<T>(path: string, form: Record<string, string>): Promise<{ "ok": boolean; "status": number; "body": Partial<T> & { "reason"?: string } }> {
	const response = await session.fetch(`${API}/admin${path}`, { "method": "POST", "headers": { "content-type": "application/x-www-form-urlencoded" }, "body": new URLSearchParams(form) });

	return { "ok": response.ok, "status": response.status, "body": await response.json().catch(() => ({})) as Partial<T> & { "reason"?: string } };
}
