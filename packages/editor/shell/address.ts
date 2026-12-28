import { site } from "../shared/site";

export const PRODUCTION = { "site": "https://editor.unusuallygood.dev", "api": "https://api.unusuallygood.dev", "app": "unusually-good-editor" };

export const isProduction = (): boolean => globalThis.location?.origin === PRODUCTION.site;

export function addressRepo(): { "owner": string; "repo": string } | undefined {
	const path = location.href.startsWith(site())
		? new URL(location.href).pathname.slice(new URL(site()).pathname.length)
		: "";
	const match = /^([^/]+)\/([^/]+)\/?$/u.exec(path);

	return match === null
		? undefined
		: {
				"owner": decodeURIComponent(match[1]),
				"repo": decodeURIComponent(match[2])
			};
}

// (what the hash links to is of the repository the address names, so it goes with it)
export function showRepo(repo: { "owner": string; "repo": string } | undefined): void {
	const named = addressRepo();
	const hash = `${named?.owner}/${named?.repo}`.toLowerCase() === `${repo?.owner}/${repo?.repo}`.toLowerCase()
		? location.hash
		: "";
	const url = (repo === undefined
		? site()
		: `${site()}${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`) + location.search + hash;

	if (url !== location.href) {
		history.replaceState(history.state, "", url);
	}
}
