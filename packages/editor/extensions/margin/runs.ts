import type { Archive } from "@brianjenkins94/util/clp";
import type { RunTrace } from "./traces";
import { compact, open } from "@brianjenkins94/util/clp";
import { GITATTRIBUTES, GITIGNORE, LOCAL_DIR, localValuesDir, SILO_DIR, withLines } from "@brianjenkins94/util/silo/layout";
import * as vscode from "vscode";

import { traceKey } from "./traces";

export const rootOf = (): vscode.Uri | undefined => vscode.workspace.workspaceFolders?.[0]?.uri;

async function read(uri: vscode.Uri): Promise<Uint8Array<ArrayBuffer> | undefined> {
	return Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => bytes as Uint8Array<ArrayBuffer>, () => undefined);
}

async function write(uri: vscode.Uri, bytes: Uint8Array): Promise<void> {
	await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
	await vscode.workspace.fs.writeFile(uri, bytes);
}

async function namesIn(folder: vscode.Uri): Promise<[string, vscode.FileType][]> {
	return Promise.resolve(vscode.workspace.fs.readDirectory(folder)).catch(() => []);
}

const COMPACTED = ".clp";

// (a run's file is named by when it ran and what it did, so the oldest and the one alike are told without opening any)
const nameOf = (run: RunTrace): string => `${run.at.replaceAll(":", "-")}.${keyOf(run)}${COMPACTED}`;
const keyOf = (run: RunTrace): string => traceKey(run).slice(0, 16);

async function seeded(root: vscode.Uri): Promise<void> {
	for (const [name, wanted] of [
		[".gitignore", GITIGNORE],
		[".gitattributes", GITATTRIBUTES]
	]) {
		const uri = vscode.Uri.joinPath(root, SILO_DIR, name);
		const updated = withLines(new TextDecoder().decode(await read(uri)), wanted);

		if (updated !== undefined) {
			await write(uri, new TextEncoder().encode(updated));
		}
	}
}

async function runsIn(folder: vscode.Uri): Promise<string[]> {
	return (await namesIn(folder)).filter(([name, type]) => type === vscode.FileType.File && name.endsWith(COMPACTED)).map(([name]) => name).toSorted((one, other) => one.localeCompare(other));
}

// What each run kept saw of a file, oldest first.
export async function keptRuns(file: string): Promise<RunTrace[]> {
	const root = rootOf();

	if (root === undefined) {
		return [];
	}

	const folder = vscode.Uri.joinPath(root, localValuesDir(file));
	const kept = await Promise.all((await runsIn(folder)).map(async (name) => read(vscode.Uri.joinPath(folder, name))));

	return (await Promise.all(kept.filter((bytes) => bytes !== undefined).map(async (bytes) => (await open(bytes)).records() as unknown as Promise<RunTrace[]>))).flat();
}

const keeping = new Map<string, Promise<void>>();

// What a run saw of a file, kept as it ran: beside the others, whatever they did, until keepRun has it placed.
export async function keepAsRan(run: RunTrace): Promise<void> {
	const root = rootOf();

	if (root !== undefined) {
		await seeded(root);
		await write(vscode.Uri.joinPath(root, localValuesDir(run.file), nameOf(run)), await compact([run]));
	}
}

// What a run saw of a file, kept in the place of what it was kept `asRan`: one that did what another kept did takes its
// place, counted, and the oldest past `keep` go. (one at a time for a file)
export async function keepRun(run: RunTrace, asRan: RunTrace, keep: number): Promise<void> {
	const root = rootOf();

	if (root === undefined) {
		return;
	}

	const folder = vscode.Uri.joinPath(root, localValuesDir(run.file));
	const kept = (keeping.get(folder.path) ?? Promise.resolve()).then(async () => {
		const names = (await runsIn(folder)).filter((name) => name !== nameOf(asRan));
		const alike = names.filter((name) => name.endsWith(`.${keyOf(run)}${COMPACTED}`));
		let { count, at } = run;

		for (const name of alike) {
			const [same] = await (await open(await read(vscode.Uri.joinPath(folder, name)))).records(["values", "calls", "source"]) as unknown as RunTrace[];

			count += same.count;
			at = same.at > at
				? same.at
				: at;
		}

		const latest = { ...run, "count": count, "at": at };
		const name = nameOf(latest);

		await write(vscode.Uri.joinPath(folder, name), await compact([latest]));

		const others = names.filter((each) => !alike.includes(each));

		for (const gone of [
			nameOf(asRan),
			...alike,
			...others.slice(0, Math.max(0, others.length + 1 - keep))
		].filter((each) => each !== name)) {
			await vscode.workspace.fs.delete(vscode.Uri.joinPath(folder, gone));
		}
	});
	const settled = kept.catch(() => undefined);

	keeping.set(folder.path, settled);
	void settled.then(() => {
		if (keeping.get(folder.path) === settled) {
			keeping.delete(folder.path);
		}
	});

	await kept;
}

function folderOf(name: string): vscode.Uri | undefined {
	const root = rootOf();

	return root === undefined
		? undefined
		: vscode.Uri.joinPath(root, LOCAL_DIR, name);
}

// Each run's values of each file, opened as they're kept.
export async function *keptArchives(folder = folderOf("values"), file = ""): AsyncGenerator<{ "file": string; "archive": Archive }> {
	for (const [name, type] of folder === undefined
		? []
		: await namesIn(folder)) {
		const uri = vscode.Uri.joinPath(folder, name);

		if (type === vscode.FileType.Directory) {
			yield* keptArchives(uri, file === ""
				? name
				: `${file}/${name}`);
		} else if (name.endsWith(COMPACTED)) {
			const bytes = await read(uri);

			if (bytes !== undefined) {
				yield { "file": file, "archive": await open(bytes) };
			}
		}
	}
}
