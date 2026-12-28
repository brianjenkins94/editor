import type { IFileSystemProviderWithFileReadWriteCapability, IStat } from "@brianjenkins94/monaco-vscode-api/main";
import type { Wanted } from "./install";
import type { Listed } from "./listed";
import { FileSystemProviderCapabilities, FileType } from "@brianjenkins94/monaco-vscode-api/main";
import { createChangeEvent, notFound, readOnly } from "../workbench/workspace-fs/provider-base";
import { FILE, inNodeModules, listed } from "./listed";
import { packageFile, packageListings } from "./stores";
import { aliases, pinned } from "./versions";

type Found = { "file": number; "want": Wanted; "path": string } | { "folder": [string, FileType][] } | undefined;

const FOLDER: IStat = {
	"type": FileType.Directory,
	"ctime": 0,
	"mtime": 0,
	"size": 0
};

// A package from npm as the workspace's node_modules would hold it in a clone: its files, read from the version
// .silo/versions.json pins as runs' packages are, unpacked on disk (npm/disk), beneath the workspace's own files and
// never written there (D-7). TypeScript reads a package's package.json and declarations here, so an import of one checks
// as it does in a clone. Only a package's listing is kept: its files are read from disk as they're asked for.
export function nodeModulesProvider(workspaceFolder: string): IFileSystemProviderWithFileReadWriteCapability {
	const root = workspaceFolder + "/node_modules";
	const packages = new Map<string, Promise<Listed | undefined>>();
	const { onDidChangeFile } = createChangeEvent();

	function packageOf(name: string): Promise<Listed | undefined> {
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

				return listed(want, listing);
			}));
		}

		return packages.get(key);
	}

	// (node_modules and a scope's folder list the packages pinned there; a package's own paths are its tarball's)
	async function find(path: string): Promise<Found> {
		if (path !== root && !path.startsWith(root + "/")) {
			return undefined;
		}

		const at = inNodeModules(Object.keys(pinned), path.slice(root.length + 1));

		if (at === undefined) {
			return undefined;
		}

		if ("folder" in at) {
			return {
				"folder": at.folder.map((name) => [name, FileType.Directory])
			};
		}

		const { pkg, sub } = at;
		const unpacking = await packageOf(pkg);
		const file = unpacking?.files.get(sub);

		if (file !== undefined) {
			return { "file": file, "want": unpacking.want, "path": sub };
		}

		const folder = unpacking?.folders.get(sub);

		return folder === undefined
			? undefined
			: {
					"folder": [...folder].map(([name, type]) => [name, type === FILE ? FileType.File : FileType.Directory])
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
