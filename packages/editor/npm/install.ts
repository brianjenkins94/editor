import type { settledReach } from "@brianjenkins94/util/silo/evidence";
import type { Compiled } from "almostnode/runtime";
import type { Packages } from "./disk";
import type { Store } from "./store";
import type { Resolved, VersionsFile } from "./versions";
import { isEntry } from "@brianjenkins94/util/env";
import { defaultContext, fs, InMemory, vfs } from "@zenfs/core";
import { keyOf } from "./disk";
import { NodeModules } from "./node-modules";

// Where a run finds its packages from npm, read from the store: its own mount, not the workspace (D-7). almostnode looks
// here last.
const MEMORY = "/node_modules";

// (beside the workspace, so ESLint's worker holds two whose packages are at versions of their own: F-240)
const memoryOf = (root: string): string => `${root.slice(0, root.lastIndexOf("/"))}${MEMORY}`;

// (the realm's mount there, made as its first package is placed)
function nodeModules(memory: string): NodeModules {
	const mounted = defaultContext.mounts.get(memory);

	if (mounted instanceof NodeModules) {
		return mounted;
	}

	const modules = new NodeModules();

	vfs.mount(memory, modules);
	// (where Vite puts a config it bundled, to import it, and takes it away)
	vfs.mount(`${memory}/.vite-temp`, InMemory.create({}));

	return modules;
}

// (a file silo keeps in .silo/, or in .silo/local/ where it isn't committed)
export const keptFiles = (root: string, file: string): string[] => [`${root}/.silo/${file}`, `${root}/.silo/local/${file}`];

function keptJson(root: string, file: string): unknown {
	for (const at of keptFiles(root, file)) {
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

// (one nested under another nested is by its path, as parse5/node_modules/entities is)
const nameOf = (nested: string): string => nested.split("/node_modules/").at(-1);

const listKey = ({ name, version }: Wanted): string => `files:${name}@${version}`;

// A package's version, as the paths of its files and their sizes, and each file's bytes as it's first read: from disk,
// where it's unpacked once (./disk), and kept in the store as a realm first lists and reads them, so a run after it
// asks the disk for nothing it read. No realm keeps a package whole: ESLint's config places 386 packages, 661 MB
// unzipped, of which a lint reads 117 MB.
function mount(modules: NodeModules, at: string, store: Store, disk: Packages, want: Wanted): void {
	let listed = store.getText(listKey(want));

	if (listed === undefined) {
		listed = disk.listing(want);
		store.putText(listKey(want), listed);
	}

	modules.place(at, new Map(listed.split("\n").filter((line) => line !== "").map(function(line) {
		const fields = line.split("\t");

		return [
			fields.slice(0, -2).join("\t"),
			Number(fields.at(-1))
		];
	})), function(path) {
		const fileKey = `file:${want.name}@${want.version}/${path}`;

		if (!store.has(fileKey)) {
			store.put(fileKey, disk.read(want, path));
		}

		return store.get(fileKey);
	}, want.version);
}

// A package the run's tree fetches, as the store keeps it.
export interface Wanted { "name": string; "version": string; "tarball"?: string }

// What a package needs from npm, as far as the pins go: it, what it depends on and what it nests, at the versions it's
// linked with, less what the store has. (a dependency the pins don't foresee is fetched alone, as its require reaches it)
function treeOf(packages: Record<string, Resolved>, store: Store, name: string): Wanted[] {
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
			visit(nameOf(dependency), pinned?.nested?.[dependency]);
		}
	})(name);

	return [
		...wanted.values()
	].filter((want) => !store.has(listKey(want)));
}

// A module's code as almostnode makes it ready to run, kept in the store, so a run after this one doesn't make it again,
// and a package's on disk too, so none does after a reload.
export function compiledIn(store: Store, disk: Packages): Compiled {
	const folders = new Map<string, string | undefined>();
	const asked = new Set<string>();

	// (the package it's a file of, at its version, and how almostnode made it, the last but one or two of the key's parts)
	function folderOf(key: string): string | undefined {
		const [path, , made] = key.split("|");
		const name = /^\/node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(path)?.[1];

		if (name === undefined) {
			return undefined;
		}

		if (!folders.has(name)) {
			// (a folder there that's no package, as Vite's own is, keeps none)
			const manifest = `${MEMORY}/${name}/package.json`;

			folders.set(name, fs.existsSync(manifest)
				? `${keyOf(name, (JSON.parse(fs.readFileSync(manifest, "utf8")) as { "version": string }).version)}.ready-${made}`
				: undefined);
		}

		return folders.get(name);
	}

	return {
		"get": function(key) {
			const code = store.getText(`compiled:${key}`);
			const of = code === undefined
				? folderOf(key)
				: undefined;

			if (of === undefined || asked.has(of)) {
				return code;
			}

			asked.add(of);
			disk.ready({ "of": of });

			return store.getText(`compiled:${key}`);
		},
		"set": function(key, code) {
			const of = folderOf(key);

			store.putText(`compiled:${key}`, code);

			if (of !== undefined) {
				disk.ready({ "of": of, "keep": `compiled:${key}` });
			}
		}
	};
}

// A package a run requires that nothing in node_modules has, at the version .silo/versions.json pins, with the versions
// of its own that it pins nested under it: from the store the session's runs share (D-7), read into it from disk the
// first time, unpacked there as the disk is first asked for it. The pins are read at the first such require, once
// `synced` says the workspace's package.json files are resolved, so a program that requires nothing from npm doesn't
// wait for them. A run that can wait on its host has the package's tree unpacked at once with `fetchAll`, as each
// fetched alone would wait on the last: of it, what earlier runs required, so what none did is fetched only as a
// require reaches it.
export function installer(root: string, store: Store, disk: Packages, synced?: Int32Array, fetchAll?: (wanted: Wanted[]) => void): (name: string, fromDir?: string) => boolean {
	const memory = memoryOf(root);
	let packages: Record<string, Resolved> | undefined;
	// (what's placed in node_modules, at which version, so a package asked for again isn't placed again)
	const placed = new Map<string, string>();

	// (a mount isn't in its folder's listing unless it's on a folder there, and esbuild looks for a package only under a
	// node_modules the listing has: D-52)
	fs.mkdirSync(memory, { "recursive": true });

	return function install(name, fromDir = "/") {
		const first = packages === undefined;

		if (first) {
			if (synced !== undefined) {
				Atomics.wait(synced, 0, 0);
			}

			packages = pinsOf(root);

			// (a scope's folder is there before any of its packages is: esbuild opens it first, and looks no further without it)
			for (const [name] of Object.entries(packages).filter(([each, { link, platform }]) => each.startsWith("@") && link === undefined && platform !== true)) {
				nodeModules(memory).directory(`/${name.split("/")[0]}`);
			}
		}

		// (one a package nests, asked for from inside that package, is placed with it: a thread started on a file of vite's
		// own rolldown binding hasn't required vite, and the version pinned at the top isn't the one vite nests)
		const outer = /\/node_modules\/((?:@[^/]+\/)?[^/]+)$/u.exec(fromDir)?.[1];

		if (outer !== undefined && outer !== name && packages[outer]?.nested?.[name] !== undefined) {
			return install(outer);
		}

		const pinned = packages[name];

		// (what the sync linked or installed into node_modules is found as the require looks again; one built for an OS or a
		// CPU, as rolldown's native bindings are, is for a machine the editor isn't, so it's skipped, nested too, as npm
		// skips one for another platform: vite nests rolldown's 13, about 20 MB apiece, which would fill the store)
		if (pinned === undefined || pinned.link !== undefined || pinned.platform === true) {
			return first;
		}

		if (placed.get(name) === pinned.version) {
			return true;
		}

		const tree = fetchAll === undefined
			? []
			: treeOf(packages, store, name);

		if (tree.length > 1) {
			fetchAll(tree);
		}

		const modules = nodeModules(memory);

		modules.placing = install;
		mount(modules, `/${name}`, store, disk, { "name": pinned.alias ?? name, "version": pinned.version, "tarball": pinned.tarball });

		for (const [inner, version] of Object.entries(pinned.nested ?? {}).filter(([each]) => packages[nameOf(each)]?.platform !== true)) {
			mount(modules, `/${name}/node_modules/${inner}`, store, disk, {
				"name": nameOf(inner),
				"version": version
			});
		}

		placed.set(name, pinned.version);

		return true;
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { tarballOf } = await import("../test/tarball-stand-in");
	const SCRATCH = `${MEMORY}/.vite-temp`;
	const { Store } = await import("./store");

	const { unpack } = await import("almostnode/packages");

	const fetched: string[] = [];
	const read: string[] = [];

	// (the disk, as its reader answers: a package's tarball holds its name and version, and each ask is counted)
	const filesOf = ({ name, version }: Wanted) => unpack(tarballOf({
		"package.json": JSON.stringify({ "name": name, "version": version })
	}));
	const disk: Packages = {
		"listing": function(want) {
			fetched.push(`${want.name}@${want.version}`);

			return [
				...filesOf(want)
			].map(([path, bytes]) => `${path}\t${bytes.byteOffset}\t${bytes.length}`).join("\n");
		},
		"read": function(want, path) {
			read.push(`${want.name}@${want.version}/${path}`);

			return filesOf(want).get(path);
		},
		"ready": function({ of, "keep": key }) {
			if (key === undefined) {
				for (const [each, code] of ready.get(of) ?? []) {
					after.putText(each, code);
				}

				return;
			}

			ready.set(of, [...ready.get(of) ?? [], [key, store.getText(key)]]);
		}
	};
	const ready = new Map<string, [string, string][]>();
	// (the store a reload makes)
	const after = new Store(new SharedArrayBuffer(1024 * 1024));

	const root = await fs.promises.mkdtemp("/run-install-");
	const store = new Store(new SharedArrayBuffer(1024 * 1024));
	const version = (path: string) => (JSON.parse(fs.readFileSync(`${path}/package.json`, "utf8")) as { "version": string }).version;

	try {
		await fs.promises.mkdir(`${root}/.silo/local`, { "recursive": true });
		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"ms": { "version": "2.1.3", "range": "^2" },
				"isomorphic-git": {
					"version": "1.30.0",
					"range": "^1",
					"nested": { "ignore": "5.3.2", "ignore/node_modules/ms": "2.1.2" }
				},
				"@brianjenkins94/hub": { "version": "1.0.0", "range": "file:packages/hub", "link": "packages/hub" },
				"@rolldown/binding-linux-x64-gnu": { "version": "1.4.0", "range": "1.4.0", "platform": true },
				"@rolldown/binding-wasm32-wasi": { "version": "1.4.0", "range": "1.4.0" },
				"vite": {
					"version": "8.4.1",
					"range": "^8",
					"nested": { "@rolldown/binding-linux-x64-gnu": "1.3.4", "@rolldown/binding-wasm32-wasi": "1.3.4" }
				}
			}
		}));

		const install = installer(root, store, disk);

		// Nothing is asked of the disk until a run requires it, and node_modules is in the root's listing before it does.
		assert.deepEqual(fetched, []);
		assert.equal(fs.readdirSync("/").includes("node_modules"), true);

		// A package from npm, required, is listed at its pinned version, not into the workspace, with the versions it pins
		// of its own nested under it.
		assert.equal(install("ms"), true);
		assert.equal(version(`${MEMORY}/ms`), "2.1.3");
		fs.writeFileSync(`${SCRATCH}/vite.config.ts.mjs`, "");
		assert.equal(fs.existsSync(`${root}/node_modules/ms`), false);
		assert.equal(install("isomorphic-git"), true);
		assert.equal(version(`${MEMORY}/isomorphic-git/node_modules/ignore`), "5.3.2");
		assert.equal(version(`${MEMORY}/isomorphic-git/node_modules/ignore/node_modules/ms`), "2.1.2");
		assert.deepEqual(fetched, [
			"ms@2.1.3",
			"isomorphic-git@1.30.0",
			"ignore@5.3.2",
			"ms@2.1.2"
		]);

		// The folder of a scope that's pinned is there before any of its packages is, as a bundler's resolver opens it first.
		assert.deepEqual(fs.readdirSync(MEMORY).sort(), ["@rolldown", "isomorphic-git", "ms"]);

		// One that's linked is the workspace's, and neither one nothing pins nor one built for a platform is asked for.
		assert.equal(install("@brianjenkins94/hub"), false);
		assert.equal(install("left-pad"), false);
		assert.equal(install("@rolldown/binding-linux-x64-gnu"), false);
		assert.equal(fetched.length, 4);

		// One a package nests, asked for from inside it, as a thread started on a file of vite's own rolldown binding asks,
		// is placed with the package that nests it, at the version it nests, not the one pinned at the top.
		assert.equal(install("@rolldown/binding-wasm32-wasi", "/node_modules/vite"), true);
		assert.equal(version(`${MEMORY}/vite/node_modules/@rolldown/binding-wasm32-wasi`), "1.3.4");
		assert.equal(install("vite"), true);
		assert.deepEqual(fetched.slice(4), ["vite@8.4.1", "@rolldown/binding-wasm32-wasi@1.3.4"]);

		// One nothing has required is there once a program looks for it, and one nothing pins isn't.
		assert.equal(version(`${MEMORY}/@rolldown/binding-wasm32-wasi`), "1.4.0");
		assert.equal(fs.existsSync(`${MEMORY}/left-pad/package.json`), false);

		// The pins are read as a run first requires a package, once the workspace's package.json files are resolved, so
		// one written after the run started counts.
		const synced = new Int32Array(new SharedArrayBuffer(4));
		const later = installer(root, store, disk, synced);

		await fs.promises.writeFile(`${root}/.silo/local/versions.json`, JSON.stringify({
			"packages": {
				"left-pad": { "version": "1.3.0", "range": "^1" }
			}
		}));
		Atomics.store(synced, 0, 1);
		assert.equal(later("left-pad"), true);
		assert.equal(version(`${MEMORY}/left-pad`), "1.3.0");

		// A run after those, with a node_modules of its own, finds what they listed and read in the session's store, and
		// the code they made ready to run, and asks the disk for none of it.
		vfs.umountSync(SCRATCH);
		vfs.umountSync(MEMORY);
		fetched.length = 0;
		read.length = 0;
		assert.equal(installer(root, store, disk)("left-pad"), true);
		assert.equal(version(`${MEMORY}/left-pad`), "1.3.0");
		assert.deepEqual([fetched, read], [[], []]);

		// Code made ready to run is there for the next run, and a package's, not a file's of the workspace, after a reload too.
		for (const key of ["/node_modules/left-pad/index.js|1x2y|4", "/workspace/index.ts|3x4y|4"]) {
			compiledIn(store, disk).set(key, "module.exports = 1;");
			assert.equal(compiledIn(store, disk).get(key), "module.exports = 1;");
		}

		assert.equal(compiledIn(after, disk).get("/node_modules/left-pad/index.js|1x2y|4"), "module.exports = 1;");
		assert.equal(compiledIn(after, disk).get("/workspace/index.ts|3x4y|4"), undefined);

		// A run that can wait on its host has a package's tree unpacked at once, as its first require reaches it: what it
		// depends on and nests, at the versions it's linked with, but not what the store has or what's built for a
		// platform.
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
		const tree = installer(root, store, disk, undefined, function(wanted) {
			asked.push(wanted);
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
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
		vfs.umountSync(SCRATCH);
		vfs.umountSync(MEMORY);
	}
}
