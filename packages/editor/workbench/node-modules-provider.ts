import type { IFileSystemProviderWithFileReadWriteCapability, IStat } from "@brianjenkins94/monaco-vscode-api/main";
import type { Wanted } from "../run/install";
import { FileSystemProviderCapabilities, FileType } from "@brianjenkins94/monaco-vscode-api/main";
import { packageFile, packageListings } from "../run/stores";
import { splitPackage } from "./node-modules-prefetch";
import { createChangeEvent, notFound, readOnly } from "./provider-base";
import { aliases, pinned } from "./versions";

interface Unpacked { "want": Wanted; "files": Map<string, number>; "folders": Map<string, Map<string, FileType>> }

type Found = { "file": number; "want": Wanted; "path": string } | { "folder": [string, FileType][] } | undefined;

const FOLDER: IStat = {
	"type": FileType.Directory,
	"ctime": 0,
	"mtime": 0,
	"size": 0
};

// (a package's files' sizes by their paths in it, and each folder's entries, the package's own folder as "": its
// listing on disk, `path\toffset\tsize` lines)
function unpacked(want: Wanted, listing: string): Unpacked {
	const files = new Map<string, number>();
	const folders = new Map<string, Map<string, FileType>>([
		[
			"",
			new Map()
		]
	]);

	for (const line of listing.split("\n").filter((each) => each !== "")) {
		const fields = line.split("\t");
		const path = fields.slice(0, -2).join("\t");
		let child = path;
		let type = FileType.File;

		files.set(path, Number(fields.at(-1)));

		for (;;) {
			const at = child.includes("/")
				? child.slice(0, child.lastIndexOf("/"))
				: "";
			const listed = folders.get(at) ?? new Map<string, FileType>();

			listed.set(at === ""
				? child
				: child.slice(at.length + 1), type);
			folders.set(at, listed);

			if (at === "") {
				break;
			}

			child = at;
			type = FileType.Directory;
		}
	}

	return { "want": want, "files": files, "folders": folders };
}

// A package from npm as the workspace's node_modules would hold it in a clone: its files, read from the version
// .silo/versions.json pins as runs' packages are, unpacked on disk (run/disk), beneath the workspace's own files and
// never written there (D-7). TypeScript reads a package's package.json and declarations here, so an import of one checks
// as it does in a clone. Only a package's listing is kept: its files are read from disk as they're asked for.
export function nodeModulesProvider(workspaceFolder: string): IFileSystemProviderWithFileReadWriteCapability {
	const root = workspaceFolder + "/node_modules";
	const packages = new Map<string, Promise<Unpacked | undefined>>();
	const { onDidChangeFile } = createChangeEvent();

	function packageOf(name: string): Promise<Unpacked | undefined> {
		const version = pinned[name];

		if (version === undefined) {
			return Promise.resolve(undefined);
		}

		const key = name + "@" + version;

		if (!packages.has(key)) {
			const want = { "name": aliases[name] ?? name, "version": version };

			packages.set(key, packageListings([want]).then(function([listing]) {
				if (listing === undefined) {
					// (asked again next time: the network may be back)
					packages.delete(key);

					return undefined;
				}

				return unpacked(want, listing);
			}));
		}

		return packages.get(key);
	}

	// (node_modules and a scope's folder list the packages pinned there; a package's own paths are its tarball's)
	async function find(path: string): Promise<Found> {
		const names = Object.keys(pinned);

		if (path === root) {
			return {
				"folder": [
					...new Set(names.map((name) => name.split("/")[0]))
				].map((name) => [name, FileType.Directory])
			};
		}

		if (!path.startsWith(root + "/")) {
			return undefined;
		}

		const { pkg, sub } = splitPackage(path.slice(root.length + 1));

		if (pkg.startsWith("@") && !pkg.includes("/")) {
			const scoped = names.filter((name) => name.startsWith(pkg + "/"));

			return scoped.length > 0
				? {
						"folder": scoped.map((name) => [
							name.slice(pkg.length + 1),
							FileType.Directory
						])
					}
				: undefined;
		}

		const unpacking = await packageOf(pkg);
		const file = unpacking?.files.get(sub);

		if (file !== undefined) {
			return { "file": file, "want": unpacking.want, "path": sub };
		}

		const folder = unpacking?.folders.get(sub);

		return folder === undefined
			? undefined
			: {
					"folder": [...folder]
				};
	}

	return {
		"capabilities": FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive | FileSystemProviderCapabilities.Readonly,
		"onDidChangeCapabilities": (() => ({
			"dispose": () => undefined
		})) as never,
		"onDidChangeFile": onDidChangeFile,
		"watch": () => ({
			"dispose": () => undefined
		}),
		"stat": async function(resource) {
			const found = await find(resource.path);

			if (found === undefined) {
				throw notFound();
			}

			return "file" in found
				? {
						"type": FileType.File,
						"ctime": 0,
						"mtime": 0,
						"size": found.file
					}
				: FOLDER;
		},
		"readFile": async function(resource) {
			const found = await find(resource.path);

			if (found === undefined || !("file" in found)) {
				throw notFound();
			}

			return packageFile(found.want, found.path);
		},
		"readdir": async function(resource) {
			const found = await find(resource.path);

			if (found === undefined || !("folder" in found)) {
				throw notFound();
			}

			return found.folder;
		},
		"writeFile": async () => Promise.reject(readOnly()),
		"mkdir": async () => Promise.reject(readOnly()),
		"delete": async () => Promise.reject(readOnly()),
		"rename": async () => Promise.reject(readOnly())
	};
}
