import { parseVirtual } from "./virtual-path";

// The site's root: where the page's entry script is, as the build is relative and the page is served at `<owner>/<repo>`
// below the root too (shell/address.ts). In dev, Vite's own client comes first, and the script's address starts at the
// server's root, which for an editor a run serves is under that server's address.
export function site(): string {
	const entry = new URL(".", document.querySelector<HTMLScriptElement>("script[type=module][src]:not([src^=\"/@vite/\"])")?.src ?? location.href);
	const served = parseVirtual(location.pathname)?.prefix;

	return served === undefined || entry.pathname.startsWith(served + "/")
		? entry.href
		: new URL(served + entry.pathname, entry).href;
}
