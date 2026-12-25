import type { SiteAnswer, SiteChunk, SiteHead, SiteRead, SiteRequest } from "../shared/site-fetch";
import { API, dpopFetch, isSignedIn } from "./session";

// (a run that's gone, or that left the rest of a body unread, never says so)
const FORGOTTEN_MS = 10 * 60_000;
const QUIET_MS = 60_000;

interface Body { "reader": ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>; "forgotten"?: ReturnType<typeof setTimeout> }

const bodies = new Map<string, Body>();
// (past the API's limit, or while it's paused, it isn't asked again at once: each call it refuses is recorded there)
let quiet: { "until": number; "why": string } | undefined;

function letGo(stream: string): void {
	const body = bodies.get(stream);

	bodies.delete(stream);
	clearTimeout(body?.forgotten);
	void body?.reader.cancel().catch(() => undefined);
}

function unread(stream: string): void {
	const body = bodies.get(stream);

	if (body !== undefined) {
		body.forgotten = setTimeout(letGo, FORGOTTEN_MS, stream);
	}
}

async function refusal(response: Response): Promise<SiteAnswer> {
	const { error, reason } = await response.json().catch(() => ({})) as { "error"?: string; "reason"?: string };

	if (error === "unreachable") {
		return { "failed": reason ?? "the site couldn't be reached" };
	}

	const why = response.status === 429
		? "too many requests went through the editor's API in the last minute"
		: reason ?? `the editor's API answered ${String(response.status)}`;

	if (response.status === 429 || response.status === 503) {
		quiet = { "until": Date.now() + QUIET_MS, "why": why };
	}

	return { "refused": why };
}

export async function fetchSite({ url, method, headers, body }: SiteRequest, signal: AbortSignal): Promise<SiteAnswer> {
	if (!isSignedIn()) {
		return { "refused": "signing in (the GitHub button, top right) lets a program reach it through the editor's API" };
	}

	if (quiet !== undefined && Date.now() < quiet.until) {
		return { "refused": quiet.why };
	}

	const response = await dpopFetch(`${API}/fetch`, {
		"method": "POST",
		"headers": { "x-request": encodeURIComponent(JSON.stringify({ "url": url, "method": method, "headers": headers })) },
		"signal": signal,
		...body === undefined
			? {}
			: { "body": body }
	}).catch((error: unknown) => (error as Error).message);

	if (typeof response === "string") {
		return { "failed": response };
	}

	const said = response.headers.get("x-response");

	if (said === null) {
		return refusal(response);
	}

	const head = JSON.parse(decodeURIComponent(said)) as SiteHead;

	if (response.body === null) {
		return head;
	}

	const stream = crypto.randomUUID();

	bodies.set(stream, { "reader": response.body.getReader() });
	unread(stream);

	return { ...head, "stream": stream };
}

export async function readSite({ stream, cancel }: SiteRead): Promise<SiteChunk> {
	const body = bodies.get(stream);

	if (body === undefined || cancel === true) {
		letGo(stream);

		return { "done": true };
	}

	clearTimeout(body.forgotten);

	const { done, value } = await body.reader.read();

	if (done) {
		letGo(stream);
	} else {
		unread(stream);
	}

	return { "done": done, "chunk": value };
}
