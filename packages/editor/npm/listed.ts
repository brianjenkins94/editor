import type { Wanted } from "./install";
import { splitPackage } from "../workbench/node-modules-prefetch";

// VS Code's own numbers for them (its FileType)
export const FILE = 1;
export const FOLDER = 2;

type Entries = Map<string, typeof FILE | typeof FOLDER>;

// A package's files' sizes by their paths in it, and each folder's entries, the package's own folder as "".
export interface Listed { "want": Wanted; "files": Map<string, number>; "folders": Map<string, Entries> }

// (its listing on disk: `path\toffset\tsize` lines)
export function listed(want: Wanted, listing: string): Listed {
	const files = new Map<string, number>();
	const folders = new Map<string, Entries>([
		[
			"",
			new Map()
		]
	]);

	for (const line of listing.split("\n").filter((each) => each !== "")) {
		const fields = line.split("\t");
		const path = fields.slice(0, -2).join("\t");
		let child = path;
		let type: typeof FILE | typeof FOLDER = FILE;

		files.set(path, Number(fields.at(-1)));

		for (;;) {
			const at = child.includes("/")
				? child.slice(0, child.lastIndexOf("/"))
				: "";
			const entries: Entries = folders.get(at) ?? new Map();

			entries.set(at === ""
				? child
				: child.slice(at.length + 1), type);
			folders.set(at, entries);

			if (at === "") {
				break;
			}

			child = at;
			type = FOLDER;
		}
	}

	return { "want": want, "files": files, "folders": folders };
}

// What a path in a node_modules holding the packages `names` is: a folder of them, itself ("") and a scope, or a path in
// one.
export function inNodeModules(names: string[], path: string): { "folder": string[] } | { "pkg": string; "sub": string } | undefined {
	if (path === "") {
		return {
			"folder": [
				...new Set(names.map((name) => name.split("/")[0]))
			]
		};
	}

	const { pkg, sub } = splitPackage(path);

	if (pkg.startsWith("@") && !pkg.includes("/")) {
		const scoped = names.filter((name) => name.startsWith(pkg + "/"));

		return scoped.length > 0
			? { "folder": scoped.map((name) => name.slice(pkg.length + 1)) }
			: undefined;
	}

	return names.includes(pkg)
		? { "pkg": pkg, "sub": sub }
		: undefined;
}
