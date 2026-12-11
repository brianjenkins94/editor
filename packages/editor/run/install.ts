import type { settledReach } from "@brianjenkins94/util/silo/evidence";
import type { Compiled } from "almostnode/runtime";
import type { Resolved, VersionsFile } from "../workbench/versions";
import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { unpack } from "almostnode/packages";
import { tarballUrl } from "../workbench/tarballs";

// Where a run finds its packages from npm, linked to the store: its own memory, not the workspace (D-7). almostnode looks
// here last.
const MEMORY = "/node_modules";

// (a file silo keeps in .silo/, or in .silo/local/ where it isn't committed)
function keptJson(root: string, file: string): unknown {
	for (const at of [`${root}/.silo/${file}`, `${root}/.silo/local/${file}`]) {
		try {
			return JSON.parse(fs.readFileSync(at, "utf8"));
		} catch {
			// (not kept there)
		}
	}

	return undefined;
}

export function pinsOf(root: string): Record<string, Resolved> {
	return (keptJson(root, "versions.json") as VersionsFile | undefined)?.packages ?? {};
}

// What the dependency baseline knows each package to do (F-62), for the gate to decide a package's calls by (D-36).
export function baselineOf(root: string): Parameters<typeof settledReach>[0] {
	return (keptJson(root, "baseline.json") ?? {});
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

// A package's version, unpacked into the store the first time a run requires it, from its tarball where the run's
// tree fetched it. (one stopped as it unpacks leaves no `.unpacked`, so the next unpacks it again)
function stored(store: string, name: string, version: string, tarball?: string): string {
	const dir = `${store}/${name}@${version}`;

	if (!fs.existsSync(`${dir}/.unpacked`)) {
		const fetched = `${dir}.tgz`;

		for (const [path, bytes] of unpack(fs.existsSync(fetched)
			? fs.readFileSync(fetched)
			: fetchSync(tarballUrl(name, version, tarball)))) {
			const file = `${dir}/${path}`;

			fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { "recursive": true });
			fs.writeFileSync(file, bytes);
		}

		fs.writeFileSync(`${dir}/.unpacked`, "");
		fs.rmSync(fetched, { "force": true });
	}

	return dir;
}

// A package the run's tree fetches, as the store keeps it.
export interface Wanted { "name": string; "version": string; "tarball"?: string }

// What a package needs from npm, as far as the pins go: it, what it depends on and what it nests, at the versions it's
// linked with, less what the store has. (a dependency the pins don't foresee is fetched alone, as its require reaches it)
function treeOf(packages: Record<string, Resolved>, store: string, name: string): Wanted[] {
	const wanted = new Map<string, Wanted>();

	(function visit(each: string, nested?: string): void {
		const pinned = packages[each];

		if (pinned?.platform === true || (nested === undefined && (pinned === undefined || pinned.link !== undefined))) {
			return;
		}

		const want: Wanted = nested === undefined
			? {
					"name": pinned.alias ?? each,
					"version": pinned.version,
					...pinned.tarball === undefined
						? {}
						: { "tarball": pinned.tarball }
				}
			: { "name": each, "version": nested };
		const key = `${want.name}@${want.version}`;

		if (wanted.has(key)) {
			return;
		}

		wanted.set(key, want);

		for (const dependency of new Set([
			...pinned?.dependencies ?? [],
			...Object.keys(pinned?.nested ?? {})
		])) {
			visit(dependency, pinned?.nested?.[dependency]);
		}
	})(name);

	return [
		...wanted.values()
	].filter((want) => !fs.existsSync(`${store}/${want.name}@${want.version}/.unpacked`) && !fs.existsSync(`${store}/${want.name}@${want.version}.tgz`));
}

function linkTo(at: string, target: string): void {
	try {
		if (fs.readlinkSync(at) === target) {
			return;
		}

		fs.unlinkSync(at);
	} catch {
		// (not linked yet)
	}

	fs.mkdirSync(at.slice(0, at.lastIndexOf("/")), { "recursive": true });
	fs.symlinkSync(target, at);
}

// A module's code as almostnode makes it ready to run, kept in the store, so a run after this one doesn't make it again.
export function compiledIn(store: string): Compiled {
	const at = (key: string): string => `${store}/compiled/${encodeURIComponent(key)}`;

	return {
		"get": function(key) {
			try {
				return fs.readFileSync(at(key), "utf8");
			} catch {
				return undefined;
			}
		},
		// (whole or not at all, as a run can be stopped as it writes; a full store keeps what it has)
		"set": function(key, code) {
			try {
				fs.mkdirSync(`${store}/compiled`, { "recursive": true });
				fs.writeFileSync(`${at(key)}.part`, code);
				fs.renameSync(`${at(key)}.part`, at(key));
			} catch {
				// (kept in this run's memory only)
			}
		}
	};
}

// A package a run requires that nothing in node_modules has, at the version .silo/versions.json pins, with the versions
// of its own that it pins nested under it: from the store the session's runs share (D-7), fetched into it the first
// time. The pins are read at the first such require, once `synced` says the workspace's package.json files are
// resolved, so a program that requires nothing from npm doesn't wait for them. A run that can wait on its host has the
// package's tree fetched at once with `fetchAll`, as each fetched alone would wait on the last: eslint's config needs 108.
export function installer(root: string, store: string, synced?: Int32Array, fetchAll?: (wanted: Wanted[]) => void): (name: string) => boolean {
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

		// (what the sync linked or installed into node_modules is found as the require looks again; one built for an OS or a
		// CPU, as rolldown's native bindings are, is for a machine the editor isn't, so it's skipped, nested too, as npm
		// skips one for another platform: vite nests rolldown's 13, about 20 MB apiece, which would fill the store)
		if (pinned === undefined || pinned.link !== undefined || pinned.platform === true) {
			return first;
		}

		const tree = fetchAll === undefined
			? []
			: treeOf(packages, store, name);

		if (tree.length > 1) {
			fetchAll(tree);
		}

		const dir = stored(store, pinned.alias ?? name, pinned.version, pinned.tarball);

		for (const [inner, version] of Object.entries(pinned.nested ?? {}).filter(([each]) => packages[each]?.platform !== true)) {
			linkTo(`${dir}/node_modules/${inner}`, stored(store, inner, version));
		}

		linkTo(`${MEMORY}/${name}`, dir);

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
	const store = await fs.promises.mkdtemp("/run-store-");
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
				"@brianjenkins94/hub": { "version": "1.0.0", "range": "file:packages/hub", "link": "packages/hub" },
				"@rolldown/binding-linux-x64-gnu": { "version": "1.4.0", "range": "1.4.0", "platform": true },
				"vite": {
					"version": "8.4.1",
					"range": "^8",
					"nested": { "@rolldown/binding-linux-x64-gnu": "1.3.4" }
				}
			}
		}));

		const install = installer(root, store);

		// Nothing is fetched until a run requires it.
		assert.deepEqual(fetched, []);

		// A package from npm, required, is fetched at its pinned version, not into the workspace, with the versions it
		// pins of its own nested under it.
		assert.equal(install("ms"), true);
		assert.equal(version(`${MEMORY}/ms`), "2.1.3");
		assert.equal(fs.existsSync(`${root}/node_modules/ms`), false);
		assert.equal(install("isomorphic-git"), true);
		assert.equal(version(`${MEMORY}/isomorphic-git/node_modules/ignore`), "5.3.2");
		assert.deepEqual(fetched, ["https://registry.npmjs.org/ms/-/ms-2.1.3.tgz", "https://registry.npmjs.org/isomorphic-git/-/isomorphic-git-1.30.0.tgz", "https://registry.npmjs.org/ignore/-/ignore-5.3.2.tgz"]);

		// One that's linked is the workspace's, and neither one nothing pins nor one built for a platform is fetched.
		assert.equal(install("@brianjenkins94/hub"), false);
		assert.equal(install("left-pad"), false);
		assert.equal(install("@rolldown/binding-linux-x64-gnu"), false);
		assert.equal(fetched.length, 3);
		assert.equal(install("vite"), true);
		assert.deepEqual(fetched.slice(3), ["https://registry.npmjs.org/vite/-/vite-8.4.1.tgz"]);

		// The pins are read as a run first requires a package, once the workspace's package.json files are resolved, so
		// one written after the run started counts.
		const synced = new Int32Array(new SharedArrayBuffer(4));
		const later = installer(root, store, synced);

		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"left-pad": { "version": "1.3.0", "range": "^1" }
			}
		}));
		Atomics.store(synced, 0, 1);
		assert.equal(later("left-pad"), true);
		assert.equal(version(`${MEMORY}/left-pad`), "1.3.0");

		// A run after those, with a memory of its own, finds what they fetched in the session's store, and the code they
		// made ready to run.
		await fs.promises.rm(MEMORY, { "recursive": true, "force": true });
		fetched.length = 0;
		assert.equal(installer(root, store)("left-pad"), true);
		assert.equal(version(`${MEMORY}/left-pad`), "1.3.0");
		assert.deepEqual(fetched, []);
		compiledIn(store).set("/node_modules/left-pad/index.js|1x2y", "module.exports = 1;");
		assert.equal(compiledIn(store).get("/node_modules/left-pad/index.js|1x2y"), "module.exports = 1;");

		// A run that can wait on its host has a package's tree fetched at once, as its first require reaches it: what it
		// depends on and nests, at the versions it's linked with, but not what the store has or what's built for a
		// platform. Each is unpacked from what was fetched.
		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"eslint": {
					"version": "9.0.0",
					"range": "^9",
					"dependencies": ["ajv", "left-pad", "@rolldown/binding-linux-x64-gnu"],
					"nested": { "ajv": "6.12.6" }
				},
				"ajv": {
					"version": "8.17.1",
					"range": "^8",
					"dependencies": ["uri-js"]
				},
				"uri-js": { "version": "4.4.1", "range": "^4" },
				"left-pad": { "version": "1.3.0", "range": "^1" },
				"@rolldown/binding-linux-x64-gnu": { "version": "1.4.0", "range": "1.4.0", "platform": true }
			}
		}));

		const asked: Wanted[][] = [];
		const tree = installer(root, store, undefined, function(wanted) {
			asked.push(wanted);

			for (const want of wanted) {
				fs.writeFileSync(`${store}/${want.name}@${want.version}.tgz`, tarballOf({
					"package.json": JSON.stringify({ "name": want.name, "version": want.version })
				}));
			}
		});

		assert.equal(tree("eslint"), true);
		assert.deepEqual(asked, [
			[
				{ "name": "eslint", "version": "9.0.0" },
				{ "name": "ajv", "version": "6.12.6" },
				{ "name": "uri-js", "version": "4.4.1" }
			]
		]);
		assert.equal(version(`${MEMORY}/eslint/node_modules/ajv`), "6.12.6");
		assert.equal(fs.existsSync(`${store}/eslint@9.0.0.tgz`), false);
		assert.deepEqual(fetched, []);
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
		await fs.promises.rm(MEMORY, { "recursive": true, "force": true });
		await fs.promises.rm(store, { "recursive": true, "force": true });
	}
}
