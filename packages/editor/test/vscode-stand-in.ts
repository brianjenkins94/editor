import type * as vscodeApi from "vscode";
import { fs } from "@zenfs/core";

const FILE = 1;
const DIRECTORY = 2;
const SYMLINK = 64;

// (VS Code's FileSystemError names what went wrong by its code: FileNotFound, FileExists)
async function named<T>(path: string, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		const { code } = error as { "code"?: string };

		if (code === "ENOENT" || code === "EEXIST") {
			throw Object.assign(new Error(`${path}: ${code}`), {
				"code": code === "ENOENT"
					? "FileNotFound"
					: "FileExists"
			});
		}

		throw error;
	}
}

async function typeOf(path: string): Promise<number> {
	const linked = (await fs.promises.lstat(path)).isSymbolicLink()
		? SYMLINK
		: 0;

	return ((await fs.promises.stat(path)).isDirectory()
		? DIRECTORY
		: FILE) | linked;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

// Enough of VS Code's api for code that reads and writes the workspace through it (workbench/versions.ts,
// terminal/fs.ts): its file system over ZenFS, as the editor's is. What else a test needs of it comes in `extra`.
export function vscodeStandIn(extra: Record<string, unknown> & { "workspace"?: Record<string, unknown> } = {}): typeof vscodeApi {
	return {
		"Uri": {
			"file": (path: string) => ({ "path": path })
		},
		...extra,
		"workspace": {
			"fs": {
				"readFile": async ({ path }) => named(path, async () => fs.promises.readFile(path)),
				"stat": async ({ path }) => named(path, async function() {
					const stat = await fs.promises.stat(path);

					return {
						"type": await typeOf(path),
						"mtime": stat.mtimeMs,
						"ctime": stat.ctimeMs,
						"size": stat.size
					};
				}),
				"readDirectory": async ({ path }) => named(path, async () => Promise.all((await fs.promises.readdir(path)).map(async (name) => [name, await typeOf(`${path}/${name}`)]))),
				"createDirectory": async ({ path }) => named(path, async () => fs.promises.mkdir(path, { "recursive": true })),
				"writeFile": async ({ path }, bytes: Uint8Array) => named(path, async function() {
					await fs.promises.mkdir(parentOf(path), { "recursive": true });
					await fs.promises.writeFile(path, bytes);
				}),
				"delete": async ({ path }, options?: { "recursive"?: boolean }) => named(path, async () => fs.promises.rm(path, { "recursive": options?.recursive === true })),
				"rename": async ({ path }, { "path": to }) => named(path, async () => fs.promises.rename(path, to)),
				"copy": async ({ path }, { "path": to }) => named(path, async () => fs.promises.cp(path, to, { "recursive": true }))
			},
			...extra["workspace"]
		}
	} as unknown as typeof vscodeApi;
}
