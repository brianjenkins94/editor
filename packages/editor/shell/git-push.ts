import type { RemoteRequest, RemoteResponse } from "../shared/git-remote";
import { isEntry } from "@brianjenkins94/util/env";
import { answerOf } from "../shared/git-remote";
import { API, dpopFetch, viaProxy } from "./session";

const GITHUB = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(\/.*)$/u;

// (github.com's git answers no other site's page itself)
const CORS_PROXY = "https://cors.isomorphic-git.org";

const READS = /\/info\/refs\?service=git-upload-pack$|\/git-upload-pack$/u;

const NOT_SIGNED_IN = "a push, or a repository that isn't public, needs you signed in with GitHub (the GitHub button, top right)";

const publicOnes = new Set<string>();

// (asked of GitHub itself, so the proxy is never told a private repository's name)
async function isPublic(repository: string): Promise<boolean> {
	if (!publicOnes.has(repository)) {
		const { connectGitHub } = await import("./github");
		const [owner, repo] = repository.split("/");

		if (await (await connectGitHub()).getRepo(owner, repo) === undefined) {
			return false;
		}

		publicOnes.add(repository);
	}

	return true;
}

export async function remote(request: RemoteRequest): Promise<RemoteResponse> {
	const { url, method, headers, body } = request;
	const match = GITHUB.exec(url);

	if (match === null) {
		throw new Error(`git here reaches github.com's repositories, not ${url}`);
	}

	const signedIn = await viaProxy();

	if (!signedIn && !(READS.test(match[2]) && await isPublic(match[1]))) {
		throw new Error(NOT_SIGNED_IN);
	}

	const response = await (signedIn ? dpopFetch : fetch)(`${signedIn ? `${API}/github/git` : `${CORS_PROXY}/github.com`}/${match[1]}.git${match[2]}`, {
		"method": method,
		"headers": headers,
		...body === undefined || body.length === 0
			? {}
			: {
					"body": new Uint8Array(body)
				}
	});

	return answerOf(response);
}

let known: Promise<{ "name": string; "email": string }> | undefined;

export async function identity(): Promise<{ "name": string; "email": string } | null> {
	if (!await viaProxy()) {
		known = undefined;

		return null;
	}

	known ??= (async () => {
		const { connectGitHub } = await import("./github");
		const user = await (await connectGitHub()).viewer() as { "login": string; "id": number; "name"?: string | null };

		return { "name": user.name ?? user.login, "email": `${user.id}+${user.login}@users.noreply.github.com` };
	})().catch((error: unknown) => {
		known = undefined;

		throw error;
	});

	return known;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// what's reached is a github.com repository, and pushed to only signed in
	await assert.rejects(remote({ "url": "https://gitlab.com/a/b.git/info/refs", "method": "GET", "headers": {} }), /reaches github\.com's repositories, not https:\/\/gitlab\.com/u);
	await assert.rejects(remote({ "url": "https://github.com/a/b.git/info/refs?service=git-receive-pack", "method": "GET", "headers": {} }), { "message": NOT_SIGNED_IN });
}
