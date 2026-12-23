import type { Listed } from "../npm/listed";
import { configure, fs, InMemory } from "@zenfs/core";
import { Disk } from "../npm/disk";
import { keptFiles, pinsOf } from "../npm/install";
import { FILE, FOLDER, inNodeModules, listed } from "../npm/listed";
import { sharedMount } from "../shared/shared-mount";
import { splitPackage } from "../workbench/node-modules-prefetch";
import { installsLocally } from "../workbench/tarballs";

// What the page gives TypeScript's server to read by: the workspace, and a channel of its own to the packages on disk.
export interface Given { "root": string; "buffer": SharedArrayBuffer; "channel": SharedArrayBuffer }

interface Stat { "type": number; "ctime": number; "mtime": number; "size": number }

interface At { "scheme": string; "path": string }

// The file system TypeScript's server has, which asks the extension host for each thing and sleeps until it's told.
export interface Asked {
	stat(uri: At): Stat;
	readFile(uri: At): Uint8Array;
	readDirectory(uri: At): [string, number][];
}

// What's read here, by path, each `undefined` for what isn't there.
interface Source {
	stat(path: string): Stat | undefined;
	read(path: string): Uint8Array | undefined;
	list(path: string): [string, number][] | undefined;
}

// (how old what's known of node_modules may be, as a load asks thousands of times a second)
const KNOWN_MS = 250;

function orMissing<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch (error) {
		if (["ENOENT", "ENOTDIR", "EISDIR"].includes((error as { "code"?: string }).code)) {
			return undefined;
		}

		throw error;
	}
}

const typeOf = (stat: { "isDirectory": () => boolean }): number => (stat.isDirectory()
	? FOLDER
	: FILE);

const workspace: Source = {
	"stat": (path) => orMissing(function() {
		const stat = fs.statSync(path);

		return { "type": typeOf(stat), "ctime": stat.ctimeMs, "mtime": stat.mtimeMs, "size": stat.size };
	}),
	"read": (path) => orMissing(() => fs.readFileSync(path)),
	"list": (path) => orMissing(() => fs.readdirSync(path, { "withFileTypes": true }).map((entry): [string, number] => [
		entry.name,
		typeOf(entry.isSymbolicLink()
			? fs.statSync(`${path}/${entry.name}`)
			: entry)
	]))
};

// The packages versions.json pins, as node_modules holds them in a clone (the page's nodeModulesProvider, where nothing
// can sleep until it's answered). Each one's listing is kept, so whether a path is there asks nobody.
function packagesIn(root: string, modules: string, disk: Disk): Source & { "owns": (path: string) => boolean } {
	const listings = new Map<string, Listed>();
	let pins: ReturnType<typeof pinsOf> = {};
	let names: string[] = [];
	let written = "";
	// (the workspace's own there, linked or from a tarball)
	let own = new Set<string>();
	let known = -Infinity;

	function look(): void {
		if (performance.now() - known < KNOWN_MS) {
			return;
		}

		const now = keptFiles(root, "versions.json").map((file) => workspace.stat(file)).map((stat) => `${stat?.mtime} ${stat?.size}`).join();

		if (now !== written) {
			written = now;
			pins = pinsOf(root);
			names = Object.keys(pins).filter((name) => !installsLocally(pins[name]));
		}

		own = new Set((workspace.list(modules) ?? []).flatMap(([name]) => (name.startsWith("@")
			? workspace.list(`${modules}/${name}`).map(([each]) => `${name}/${each}`)
			: name)));
		known = performance.now();
	}

	function listingOf(name: string): Listed | undefined {
		const want = { "name": pins[name].alias ?? name, "version": pins[name].version };
		const key = `${want.name}@${want.version}`;

		if (!listings.has(key)) {
			try {
				listings.set(key, listed(want, disk.listing(want)));
			} catch {
				// (it couldn't be fetched, so it's asked for again next time: the network may be back)
			}
		}

		return listings.get(key);
	}

	function find(path: string): { "folder": [string, number][] } | { "file": number; "in": Listed; "sub": string } | undefined {
		look();

		const at = inNodeModules(names, path.slice(modules.length + 1));

		if (at === undefined) {
			return undefined;
		}

		if ("folder" in at) {
			return { "folder": at.folder.map((name) => [name, FOLDER]) };
		}

		const listing = listingOf(at.pkg);
		const folder = listing?.folders.get(at.sub);

		if (folder !== undefined) {
			return { "folder": [...folder] };
		}

		return listing?.files.has(at.sub) === true
			? { "file": listing.files.get(at.sub), "in": listing, "sub": at.sub }
			: undefined;
	}

	return {
		"stat": function(path) {
			const found = find(path);

			return found && {
				"type": "file" in found
					? FILE
					: FOLDER,
				"ctime": 0,
				"mtime": 0,
				"size": "file" in found
					? found.file
					: 0
			};
		},
		"read": function(path) {
			const found = find(path);

			return found !== undefined && "file" in found
				? disk.read(found.in.want, found.sub)
				: undefined;
		},
		"list": function(path) {
			const found = find(path);

			return found !== undefined && "folder" in found
				? found.folder
				: undefined;
		},
		"owns": function(path) {
			look();

			return !own.has(splitPackage(path.slice(modules.length + 1)).pkg);
		}
	};
}

// TypeScript's server's file system, reading the workspace from the memory the page shares and the packages from disk,
// both from its own worker, and asking only for what's elsewhere, as its own library is: what's asked for goes to the
// extension host, the page and back, about a millisecond each, and this repository's projects ask 44,000 things (F-172).
export default async function typeServerFiles(asked: Asked, { root, buffer, channel }: Given): Promise<Asked> {
	await configure({
		"mounts": {
			"/": InMemory,
			[root]: sharedMount(buffer)
		}
	});

	const modules = `${root}/node_modules`;
	const packages = packagesIn(root, modules, new Disk(channel));

	function sourcesOf(path: string): Source[] {
		if (path !== modules && !path.startsWith(modules + "/")) {
			return [workspace];
		}

		// (node_modules, and a scope's folder in it, hold both)
		if (/^(?:\/@[^/]*)?$/u.test(path.slice(modules.length))) {
			return [packages, workspace];
		}

		return packages.owns(path)
			? [packages]
			: [workspace];
	}

	function answer<T>(uri: At, ask: (uri: At) => T, read: (source: Source, path: string) => T | undefined): T {
		if (uri.scheme !== "file" || (uri.path !== root && !uri.path.startsWith(root + "/"))) {
			return ask(uri);
		}

		for (const source of sourcesOf(uri.path)) {
			const found = read(source, uri.path);

			if (found !== undefined) {
				return found;
			}
		}

		throw new Error(`${uri.path} isn't there.`);
	}

	return Object.assign(Object.create(asked) as Asked, {
		"stat": (uri: At) => answer(uri, (each) => asked.stat(each), (source, path) => source.stat(path)),
		"readFile": (uri: At) => answer(uri, (each) => asked.readFile(each), (source, path) => source.read(path)),
		"readDirectory": (uri: At) => answer(uri, (each) => asked.readDirectory(each), function(source, path) {
			const lists = sourcesOf(path).map((each) => each.list(path)).filter((list) => list !== undefined);

			return lists.length === 0
				? undefined
				: [...new Map(lists.flat())];
		})
	});
}
