import type * as vscodeApi from "vscode";
import type { Manifest } from "./tarballs";
import type { Resolved } from "./versions";
import { fs as store } from "@zenfs/core";
import { callerFs } from "../shared/fs-caller";
import { installedWith, installsLocally, tarball } from "./tarballs";

const fs = callerFs(store, "install");

const unpackedFrom = new Map<string, string>();

function manifestAt(path: string): Manifest | undefined {
	try {
		return JSON.parse(fs.readFileSync(path, "utf8")) as Manifest;
	} catch {
		return undefined;
	}
}

function lstat(path: string): ReturnType<typeof fs.lstatSync> | undefined {
	try {
		return fs.lstatSync(path);
	} catch {
		return undefined;
	}
}

async function clear(vscode: typeof vscodeApi, path: string): Promise<void> {
	const at = lstat(path);

	if (at?.isSymbolicLink() === true) {
		fs.unlinkSync(path);
	} else if (at !== undefined) {
		await vscode.workspace.fs.delete(vscode.Uri.file(path), { "recursive": true, "useTrash": false });
	}
}

async function link(vscode: typeof vscodeApi, path: string, target: string): Promise<boolean> {
	if (lstat(path)?.isSymbolicLink() === true && fs.readlinkSync(path) === target) {
		return false;
	}

	await clear(vscode, path);
	fs.mkdirSync(path.slice(0, path.lastIndexOf("/")), { "recursive": true });
	fs.symlinkSync(target, path);

	return true;
}

function holds(path: string, bytes: Uint8Array): boolean {
	try {
		const held = fs.readFileSync(path);

		return held.length === bytes.length && held.every((byte, at) => byte === bytes[at]);
	} catch {
		return false;
	}
}

// A tarball published elsewhere is fetched once a session, as its URL names its newest and its version doesn't change
// with it: util's from Pages is always 0.1.0. It's written only where it changed, and the one there is kept when it
// can't be fetched.
async function unpackAt(vscode: typeof vscodeApi, path: string, name: string, each: Resolved): Promise<boolean> {
	const url = each.tarball ?? "";
	const present = lstat(path)?.isSymbolicLink() === true
		? undefined
		: manifestAt(`${path}/package.json`);

	if (present !== undefined && unpackedFrom.get(path) === url) {
		return false;
	}

	const { unpack } = await import("almostnode/packages");
	let fetched: Uint8Array;

	try {
		fetched = await tarball(name, each.version, url);
	} catch (error) {
		if (present !== undefined) {
			return false;
		}

		throw error;
	}

	const files = unpack(fetched);

	unpackedFrom.set(path, url);

	if (present !== undefined && [...files].every(([file, bytes]) => holds(`${path}/${file}`, bytes))) {
		return false;
	}

	await clear(vscode, path);
	await Promise.all([...files].map(async ([file, bytes]) => vscode.workspace.fs.writeFile(vscode.Uri.file(`${path}/${file}`), bytes)));

	return true;
}

export async function install(vscode: typeof vscodeApi, root: string, packages: Record<string, Resolved>): Promise<{ "installed": Record<string, Resolved>; "wants": Record<string, string>; "changed": boolean }> {
	const installed: Record<string, Resolved> = {};
	const wants: Record<string, string> = {};
	let changed = false;

	await Promise.all(Object.entries(packages).filter(([, each]) => installsLocally(each)).map(async ([name, each]) => {
		const path = `${root}/node_modules/${name}`;

		try {
			if (each.link === undefined) {
				changed = await unpackAt(vscode, path, name, each) || changed;
			} else if (manifestAt(`${root}/${each.link}/package.json`) === undefined) {
				throw new Error(`${each.link} has no package.json`);
			} else {
				changed = await link(vscode, path, `${root}/${each.link}`) || changed;
			}

			const manifest = manifestAt(`${path}/package.json`) ?? {};
			const ranges = installedWith(manifest);

			installed[name] = {
				...each,
				"version": manifest.version ?? each.version,
				"dependencies": Object.keys(ranges).toSorted()
			};

			if (each.link === undefined) {
				Object.assign(wants, ranges);
			}
		} catch (error) {
			console.warn(`[install] ${name} (${each.range}) couldn't be installed:`, error instanceof Error
				? error.message
				: String(error));
		}
	}));

	return { "installed": installed, "wants": wants, "changed": changed };
}
