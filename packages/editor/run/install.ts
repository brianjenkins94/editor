import type { Resolved, VersionsFile } from "../workbench/versions";
import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { unpack } from "almostnode/packages";
import { tarballUrl } from "../workbench/tarballs";

// Where a run's packages from npm go: its own memory, not the workspace (D-7). almostnode looks here last.
const MEMORY = "/node_modules";

export function pinsOf(root: string): Record<string, Resolved> {
	for (const at of [`${root}/.silo/versions.json`, `${root}/.silo/local/versions.json`]) {
		try {
			return (JSON.parse(fs.readFileSync(at, "utf8")) as VersionsFile).packages;
		} catch {
			// (not kept there)
		}
	}

	return {};
}

// (almostnode asks synchronously, and a worker may wait on a request)
function fetchSync(url: string): Uint8Array {
	const request = new XMLHttpRequest();

	request.open("GET", url, false);
	request.responseType = "arraybuffer";
	request.send();

	if (request.status !== 200) {
		throw new Error(`${url} answered ${request.status}.`);
	}

	return new Uint8Array(request.response as ArrayBuffer);
}

function unpackAt(dir: string, name: string, version: string, tarball?: string): void {
	for (const [path, bytes] of unpack(fetchSync(tarballUrl(name, version, tarball)))) {
		const file = `${dir}/${path}`;

		fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { "recursive": true });
		fs.writeFileSync(file, bytes);
	}
}

// A package a run requires that nothing in node_modules has, fetched at the version .silo/versions.json pins, with the
// versions of its own that it pins nested under it. The pins are read at the first such require, once `synced` says the
// workspace's package.json files are resolved, so a program that requires nothing from npm doesn't wait for them.
export function installer(root: string, synced?: Int32Array): (name: string) => boolean {
	let packages: Record<string, Resolved> | undefined;

	return function(name) {
		const first = packages === undefined;

		if (first) {
			if (synced !== undefined) {
				Atomics.wait(synced, 0, 0);
			}

			packages = pinsOf(root);
		}

		const pinned = packages[name];

		// (what the sync linked or installed into node_modules is found as the require looks again)
		if (pinned === undefined || pinned.link !== undefined) {
			return first;
		}

		unpackAt(`${MEMORY}/${name}`, pinned.alias ?? name, pinned.version, pinned.tarball);

		for (const [inner, version] of Object.entries(pinned.nested ?? {})) {
			unpackAt(`${MEMORY}/${name}/node_modules/${inner}`, inner, version);
		}

		return true;
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { tarballOf } = await import("../test/tarball-stand-in");

	const fetched: string[] = [];

	// (the network, asked synchronously: a package's tarball holds its name and version)
	globalThis.XMLHttpRequest = class {
		public "status" = 0;
		public "response": ArrayBuffer;
		public "responseType" = "";
		public "url" = "";

		public open(_: string, url: string) {
			this.url = url;
		}

		public send() {
			const [, name, version] = /^https:\/\/registry\.npmjs\.org\/(.+)\/-\/.+-(\d[^/]*)\.tgz$/u.exec(this.url);

			fetched.push(this.url);
			this.status = 200;
			this.response = tarballOf({
				"package.json": JSON.stringify({ "name": name, "version": version })
			}).buffer;
		}
	} as unknown as typeof XMLHttpRequest;

	const root = await fs.promises.mkdtemp("/run-install-");
	const version = (path: string) => (JSON.parse(fs.readFileSync(`${path}/package.json`, "utf8")) as { "version": string }).version;

	try {
		await fs.promises.mkdir(`${root}/.silo/local`, { "recursive": true });
		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"ms": { "version": "2.1.3", "range": "^2" },
				"isomorphic-git": {
					"version": "1.30.0",
					"range": "^1",
					"nested": { "ignore": "5.3.2" }
				},
				"@brianjenkins94/hub": { "version": "1.0.0", "range": "file:packages/hub", "link": "packages/hub" }
			}
		}));

		const install = installer(root);

		// Nothing is fetched until a run requires it.
		assert.deepEqual(fetched, []);

		// A package from npm, required, is fetched at its pinned version into the run's memory, not the workspace, with
		// the versions it pins of its own nested under it.
		assert.equal(install("ms"), true);
		assert.equal(version(`${MEMORY}/ms`), "2.1.3");
		assert.equal(fs.existsSync(`${root}/node_modules/ms`), false);
		assert.equal(install("isomorphic-git"), true);
		assert.equal(version(`${MEMORY}/isomorphic-git/node_modules/ignore`), "5.3.2");
		assert.deepEqual(fetched, ["https://registry.npmjs.org/ms/-/ms-2.1.3.tgz", "https://registry.npmjs.org/isomorphic-git/-/isomorphic-git-1.30.0.tgz", "https://registry.npmjs.org/ignore/-/ignore-5.3.2.tgz"]);

		// One that's linked is the workspace's, and one nothing pins isn't fetched.
		assert.equal(install("@brianjenkins94/hub"), false);
		assert.equal(install("left-pad"), false);
		assert.equal(fetched.length, 3);

		// The pins are read as a run first requires a package, once the workspace's package.json files are resolved, so
		// one written after the run started counts.
		const synced = new Int32Array(new SharedArrayBuffer(4));
		const later = installer(root, synced);

		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"left-pad": { "version": "1.3.0", "range": "^1" }
			}
		}));
		Atomics.store(synced, 0, 1);
		assert.equal(later("left-pad"), true);
		assert.equal(version(`${MEMORY}/left-pad`), "1.3.0");
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
		await fs.promises.rm(MEMORY, { "recursive": true, "force": true });
	}
}
