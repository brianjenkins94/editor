const VIRTUAL_RE = /\/__virtual__\/([^/]+)\/(\d+)(\/[^?#]*|$)/u;

export function virtualUrl(base: string, tab: string, port: number): string {
	return `${base}__virtual__/${tab}/${String(port)}/`;
}

// The channel a page's sockets to a run's server are on, and the lock its run holds while it serves.
export function socketsOf(tab: string, port: number): string {
	return `editor.sockets.${tab}.${String(port)}`;
}

export interface VirtualPath {
	"tab": string;
	"port": number;
	"rest": string;
	"prefix": string;
}

// The site of the editor a page's server runs in, by the page's path: the outermost's, where one is served in another.
export function outerSite(pathname: string): string | undefined {
	const at = pathname.indexOf("/__virtual__/");

	return at === -1
		? undefined
		: pathname.slice(0, at + 1);
}

export function parseVirtual(pathname: string): VirtualPath | undefined {
	const match = VIRTUAL_RE.exec(pathname);

	if (match === null) {
		return undefined;
	}

	const [whole, tab, port, rest] = match as unknown as [string, string, string, string];

	return { "tab": tab, "port": Number(port), "rest": rest, "prefix": pathname.slice(0, match.index + whole.length - rest.length) };
}
