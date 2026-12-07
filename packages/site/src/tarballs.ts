import { isEntry } from "@brianjenkins94/util/env";

// editor.unusuallygood.dev's package addresses: `/env/<owner>/<repo>/<workspace>@<version>.tgz` redirects to that
// release's tarball on GitHub, where util-publish uploads it (a release `<workspace>@<version>`, its asset
// `<name>.<date>.tgz`), so a package.json can name a package by version without our serving its bytes. `@latest` redirects
// to the newest published release of the workspace's series, by its own address, so what installs it records the version;
// a series with none published yet, and `@prerelease`, go to the copies util-publish keeps on the repository's Pages.
// Only these paths run this (editor.jsonc's run_worker_first); every other is the editor's static site.
// A page's fetch of a version (the editor's in-browser install) is answered with the release's bytes instead: GitHub's
// downloads send no CORS headers, so a page can't follow that redirect. Only a published release's tarball passes through.

interface Env { "ASSETS": Fetcher; "GITHUB_TOKEN"?: string }

interface Release { "tag_name": string; "draft": boolean; "prerelease": boolean; "assets": { "name": string; "browser_download_url": string }[] }

const ADDRESS = /^\/env\/([\w.-]+)\/([\w.-]+)\/(.+)@([^@/]+)\.tgz$/u;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/u;
const MOVES = 300;
const PINNED = 60 * 60 * 24 * 365;

const redirect = (to: string, seconds: number): Response => new Response(null, { "status": 302, "headers": { "Location": to, "Cache-Control": `public, max-age=${String(seconds)}${seconds === PINNED ? ", immutable" : ""}`, "Access-Control-Allow-Origin": "*" } });

const said = (status: number, text: string): Response => new Response(`${text}\n`, { "status": status, "headers": { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });

const fromPage = (request: Request): boolean => {
	const mode = request.headers.get("Sec-Fetch-Mode");

	return mode !== null && mode !== "navigate";
};

async function through(to: string): Promise<Response> {
	const answer = await fetch(to);

	if (!answer.ok || answer.body === null) {
		return said(503, `GitHub didn't send ${to} (${String(answer.status)}): try again shortly.`);
	}

	return new Response(answer.body, { "status": 200, "headers": { "Content-Type": "application/gzip", "Cache-Control": `public, max-age=${String(PINNED)}, immutable`, "Access-Control-Allow-Origin": "*", ...answer.headers.has("Content-Length") ? { "Content-Length": answer.headers.get("Content-Length")! } : {} } });
}

const newer = (a: string, b: string): boolean => {
	const [one, other] = [VERSION.exec(a), VERSION.exec(b)];

	for (let part = 1; part <= 3; part += 1) {
		if (Number(one?.[part]) !== Number(other?.[part])) {
			return Number(one?.[part]) > Number(other?.[part]);
		}
	}

	return false;
};

async function releasesOf(owner: string, repo: string, env: Env): Promise<Release[] | Response> {
	const found: Release[] = [];

	for (let page = 1; page <= 5; page += 1) {
		const answer = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=100&page=${String(page)}`, { "headers": { "Accept": "application/vnd.github+json", "User-Agent": "editor.unusuallygood.dev", ...env.GITHUB_TOKEN === undefined ? {} : { "Authorization": `Bearer ${env.GITHUB_TOKEN}` } } });

		if (answer.status === 404) {
			return said(404, `No repository ${owner}/${repo} on GitHub, or not a public one.`);
		}

		if (!answer.ok) {
			return said(503, `GitHub didn't list ${owner}/${repo}'s releases (${String(answer.status)}): try again shortly.`);
		}

		const listed = await answer.json() as Release[];

		found.push(...listed);

		if (listed.length < 100) {
			break;
		}
	}

	return found.filter((release) => !release.draft);
}

export async function resolve(request: Request, env: Env): Promise<Response> {
	const address = ADDRESS.exec(new URL(request.url).pathname);

	if (address === null) {
		return said(404, "A package's address is /env/<owner>/<repo>/<workspace>@<version, latest or prerelease>.tgz.");
	}

	const [, owner, repo, workspace, wanted] = address;
	const pages = `https://${owner}.github.io/${repo}/${workspace}@${wanted === "prerelease" ? "prerelease" : "latest"}.tgz`;

	if (wanted === "prerelease") {
		return redirect(pages, MOVES);
	}

	if (wanted !== "latest" && !VERSION.test(wanted)) {
		return said(404, `${wanted} isn't a version: ask for one (1.2.3), latest or prerelease.`);
	}

	const releases = await releasesOf(owner, repo, env);

	if (releases instanceof Response) {
		return releases;
	}

	const series = releases.filter((release) => !release.prerelease && release.tag_name.startsWith(`${workspace}@`) && VERSION.test(release.tag_name.slice(workspace.length + 1)));

	if (wanted === "latest") {
		const newest = series.map((release) => release.tag_name.slice(workspace.length + 1)).reduce<string | undefined>((best, version) => (best === undefined || newer(version, best) ? version : best), undefined);

		return newest === undefined ? redirect(pages, MOVES) : redirect(new URL(`/env/${owner}/${repo}/${workspace}@${newest}.tgz`, request.url).href, MOVES);
	}

	const asset = series.find((release) => release.tag_name === `${workspace}@${wanted}`)?.assets.find((each) => each.name.endsWith(".tgz"));

	if (asset === undefined) {
		return said(404, `${owner}/${repo} has no published release ${workspace}@${wanted} with a tarball.`);
	}

	return fromPage(request) ? through(asset.browser_download_url) : redirect(asset.browser_download_url, PINNED);
}

export default {
	async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
		if (!ADDRESS.test(new URL(request.url).pathname)) {
			return env.ASSETS.fetch(request);
		}

		const cache = (globalThis as unknown as { "caches"?: { "default": Cache } }).caches?.default;
		const keyed = new URL(request.url);

		if (fromPage(request)) {
			keyed.searchParams.set("page", "");
		}

		const key = new Request(keyed.href);
		const kept = request.method === "GET" ? await cache?.match(key) : undefined;

		if (kept !== undefined) {
			return kept;
		}

		const answer = await resolve(request, env);

		if ((answer.status === 302 || answer.status === 200) && request.method === "GET") {
			context.waitUntil(cache?.put(key, answer.clone()) ?? Promise.resolve());
		}

		return answer;
	}
} satisfies ExportedHandler<Env>;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const DOWNLOAD = "https://github.com/someone/thing/releases/download/components/app-window@0.2.0/app-window.2026-11-20.tgz";
	const released = (tag: string, published = { "draft": false, "prerelease": false }) => ({ "tag_name": tag, ...published, "assets": tag === "components/app-window@0.2.0" ? [{ "name": "app-window.2026-11-20.tgz", "browser_download_url": DOWNLOAD }] : [] });
	const BYTES = [31, 139, 8];

	let listed = [];

	// (GitHub: its releases API, and a release's download)
	globalThis.fetch = (async function(url: string) {
		if (url === DOWNLOAD) {
			return new Response(new Uint8Array(BYTES), { "headers": { "Content-Length": String(BYTES.length) } });
		}

		return Response.json(listed);
	}) as typeof fetch;

	const ask = (path: string, headers: Record<string, string> = {}) => resolve(new Request(`https://editor.unusuallygood.dev${path}`, { "headers": headers }), { "ASSETS": undefined });

	// a package address redirects to that published release's tarball on GitHub
	{
		listed = [released("components/app-window@0.2.0")];

		const answer = await ask("/env/someone/thing/components/app-window@0.2.0.tgz");

		assert.equal(answer.status, 302);
		assert.equal(answer.headers.get("Location"), DOWNLOAD);
	}

	// `@latest` to the newest published version's own address
	{
		listed = [
			released("components/app-window@0.9.0"),
			released("components/app-window@0.10.0"),
			released("components/app-window@0.11.0", { "draft": true, "prerelease": false }),
			released("components/app-window@0.12.0", { "draft": false, "prerelease": true }),
			released("packages/hub@9.0.0")
		];

		const answer = await ask("/env/someone/thing/components/app-window@latest.tgz");

		assert.equal(answer.status, 302);
		assert.equal(answer.headers.get("Location"), "https://editor.unusuallygood.dev/env/someone/thing/components/app-window@0.10.0.tgz");
	}

	// a page's fetch gets the tarball passed through with CORS instead, since GitHub's downloads send none
	{
		listed = [released("components/app-window@0.2.0")];

		const answer = await ask("/env/someone/thing/components/app-window@0.2.0.tgz", { "Sec-Fetch-Mode": "cors" });

		assert.equal(answer.status, 200);
		assert.equal(answer.headers.get("Access-Control-Allow-Origin"), "*");
		assert.deepEqual([...new Uint8Array(await answer.arrayBuffer())], BYTES);
	}
}
