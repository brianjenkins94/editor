import type { IFileSystemProviderWithFileReadWriteCapability, IStat } from "@brianjenkins94/monaco-vscode-api/main";
import { FileSystemProviderCapabilities, FileType } from "@brianjenkins94/monaco-vscode-api/main";
import { splitPackage } from "./node-modules-prefetch";
import { createChangeEvent, notFound, readOnly } from "./provider-base";
import { tarball } from "./tarballs";
import { aliases, pinned } from "./versions";

interface Unpacked { "files": Map<string, Uint8Array>; "folders": Map<string, Map<string, FileType>> }

type Found = { "file": Uint8Array } | { "folder": [string, FileType][] } | undefined;

const FOLDER: IStat = {
	"type": FileType.Directory,
	"ctime": 0,
	"mtime": 0,
	"size": 0
};

// (a package's files by their paths in it, and each folder's entries, the package's own folder as "")
function unpacked(entries: Iterable<[string, Uint8Array]>): Unpacked {
	const files = new Map<string, Uint8Array>();
	const folders = new Map<string, Map<string, FileType>>([
		[
			"",
			new Map()
		]
	]);

	for (const [path, data] of entries) {
		let child = path;
		let type = FileType.File;

		files.set(path, data);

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

	return { "files": files, "folders": folders };
}

// A package from npm as the workspace's node_modules would hold it in a clone: its files, read from the tarball of the
// version .silo/versions.json pins, beneath the workspace's own files and never written there (D-7). TypeScript reads a
// package's package.json and declarations here, so an import of one checks as it does in a clone.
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
			packages.set(key, Promise.all([
				import("almostnode/packages"),
				tarball(aliases[name] ?? name, version)
			]).then(([{ unpack }, bytes]) => unpacked(unpack(bytes))).catch(function() {
				// (asked again next time: the network may be back)
				packages.delete(key);

				return undefined;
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
			return { "file": file };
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
						"size": found.file.length
					}
				: FOLDER;
		},
		"readFile": async function(resource) {
			const found = await find(resource.path);

			if (found === undefined || !("file" in found)) {
				throw notFound();
			}

			return found.file;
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
