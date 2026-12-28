import { isEntry } from "@brianjenkins94/util/env";
import { outerSite } from "../shared/virtual-path";

// Where ESLint's bundle is loaded from: the outer editor's, for one served in the editor, if it was made as this one's
// would be (`madeBy`), as making it there takes over three minutes. Its packages are at the versions the outer has.
export async function bundleSite(worker: string, madeBy: string): Promise<URL> {
	const outerAt = outerSite(new URL(worker).pathname);

	if (outerAt !== undefined) {
		const outer = new URL(outerAt + "__vscode__/eslint/", worker);

		try {
			if (await (await fetch(new URL("made-by.json", outer))).json() === madeBy) {
				return outer;
			}
		} catch {
			// (it has none, or doesn't say how it was made)
		}
	}

	return new URL("../eslint/", worker);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createServer } = await import("node:http");
	const server = createServer(function({ url }, response) {
		const found = url === "/editor/__vscode__/eslint/made-by.json";

		response.statusCode = found
			? 200
			: 404;
		response.end(found
			? "\"1a2b\""
			: "Not found");
	});

	await new Promise<void>(function(resolve) {
		server.listen(0, "127.0.0.1", resolve);
	});

	const site = `http://127.0.0.1:${(server.address() as { "port": number }).port}/`;
	const from = async (worker: string, madeBy: string) => (await bundleSite(site + worker, madeBy)).href.slice(site.length);

	try {
		const own = "editor/__virtual__/00cd7ebc/5173/__vscode__/";

		// One served in the editor takes the outer's, however deep it is, unless it'd make its own otherwise.
		assert.equal(await from(own + "assets/eslint-worker.js", "1a2b"), "editor/__vscode__/eslint/");
		assert.equal(await from(own + "__virtual__/11de8fcd/5173/__vscode__/assets/eslint-worker.js", "1a2b"), "editor/__vscode__/eslint/");
		assert.equal(await from(own + "assets/eslint-worker.js", "3c4d"), own + "eslint/");

		// One served by an editor that doesn't say, and one that's served in none, have their own.
		assert.equal(await from("other/__virtual__/00cd7ebc/5173/__vscode__/assets/eslint-worker.js", "1a2b"), "other/__virtual__/00cd7ebc/5173/__vscode__/eslint/");
		assert.equal(await from("editor/__vscode__/assets/eslint-worker.js", "3c4d"), "editor/__vscode__/eslint/");
	} finally {
		server.close();
	}
}
