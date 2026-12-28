import { isEntry } from "@brianjenkins94/util/env";

// How long a server that names no page is waited on.
const WAIT = 1000;

// How much of what's said is looked back over.
const KEPT = 4000;

// The page a server says to open, as Vite's "Local: http://localhost:5173/components/index.html" does: its path, once it's
// said, and undefined for one that names none. `heard` is given what the program writes as it writes it.
export function pageSaid(wait = WAIT): { "heard": (text: string) => void; "pageOf": (port: number) => Promise<string | undefined> } {
	const { promise, resolve } = Promise.withResolvers<string | undefined>();
	let said = "";
	let port: number | undefined;

	function look() {
		// (Vite colors the port apart from the rest)
		// eslint-disable-next-line no-control-regex -- a color is one
		const plain = said.replace(/\u001B\[[\d;]*m/gu, "");
		// (one still being written ends where its text does)
		const path = new RegExp(`https?://(?:localhost|127\\.0\\.0\\.1):${String(port)}(/[^\\s"'<>)]*)?\\s`, "u").exec(plain);

		if (path !== null) {
			resolve(path[1]);
		}
	}

	return {
		"heard": function(text) {
			said = (said + text).slice(-KEPT);

			if (port !== undefined) {
				look();
			}
		},
		"pageOf": function(listening) {
			port = listening;
			look();
			setTimeout(() => {
				resolve(undefined);
			}, wait);

			return promise;
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// Said after it listens, a write at a time, its port in bold.
	const vite = pageSaid();
	const page = vite.pageOf(5173);

	vite.heard("\u001B[32m➜\u001B[39m  Local: http://localhost:\u001B[1m51");
	vite.heard("73\u001B[22m/components/index.html\u001B[39m\n");
	assert.equal(await page, "/components/index.html");

	// Said before, beside another server's.
	const both = pageSaid();

	both.heard("API at http://localhost:8787/v1\nOpen http://localhost:3000/admin\n");
	assert.equal(await both.pageOf(3000), "/admin");

	// One that names no page.
	assert.equal(await pageSaid(5).pageOf(3000), undefined);
}
