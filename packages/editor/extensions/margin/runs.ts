import type { RunTrace } from "./traces";
import { GITATTRIBUTES, GITIGNORE, localTracesPath, SILO_DIR, withLines } from "@brianjenkins94/util/silo/layout";
import * as vscode from "vscode";

import { gunzip, gzip } from "../../shared/gzip";
import { parseTraces, tracesText, withRun } from "./traces";

const rootOf = (): vscode.Uri | undefined => vscode.workspace.workspaceFolders?.[0]?.uri;

async function read(uri: vscode.Uri): Promise<Uint8Array<ArrayBuffer> | undefined> {
	return Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => bytes as Uint8Array<ArrayBuffer>, () => undefined);
}

async function write(uri: vscode.Uri, bytes: Uint8Array): Promise<void> {
	await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
	await vscode.workspace.fs.writeFile(uri, bytes);
}

// (a run's values say the same few things over and over: 192 MB of them is 11 MB so, of the workspace's 512)
const tracesIn = (root: vscode.Uri, file: string): vscode.Uri => vscode.Uri.joinPath(root, `${localTracesPath(file)}.gz`);

async function readTraces(uri: vscode.Uri): Promise<RunTrace[]> {
	const bytes = await read(uri);

	return bytes === undefined
		? []
		: parseTraces(await gunzip(bytes));
}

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

export async function keptRuns(file: string): Promise<RunTrace[]> {
	const root = rootOf();

	return root === undefined
		? []
		: readTraces(tracesIn(root, file));
}

const keeping = new Map<string, Promise<void>>();

// (one change to a file's runs at a time)
async function changed(uri: vscode.Uri, change: (traces: RunTrace[]) => RunTrace[]): Promise<void> {
	const kept = (keeping.get(uri.path) ?? Promise.resolve()).then(async () => {
		await write(uri, new Uint8Array(await gzip(tracesText(change(await readTraces(uri))))));
	});
	const settled = kept.catch(() => undefined);

	keeping.set(uri.path, settled);
	void settled.then(() => {
		if (keeping.get(uri.path) === settled) {
			keeping.delete(uri.path);
		}
	});

	await kept;
}

export async function keepRun(run: RunTrace, keep: number): Promise<void> {
	const root = rootOf();

	if (root === undefined) {
		return;
	}

	await seeded(root);
	await changed(tracesIn(root, run.file), (traces) => withRun(traces, run, keep));
}

// TODO: Delete these two once no browser has traces kept as text, as they were until 2026-12-26.
function tracesFolder(): vscode.Uri | undefined {
	const root = rootOf();

	return root === undefined
		? undefined
		: vscode.Uri.joinPath(root, localTracesPath(""), "..");
}

export async function zipKept(keep: number, folder = tracesFolder()): Promise<void> {
	if (folder === undefined) {
		return;
	}

	for (const [name, type] of await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).catch(() => [])) {
		const uri = vscode.Uri.joinPath(folder, name);

		if (type === vscode.FileType.Directory) {
			await zipKept(keep, uri);
		} else if (name.endsWith(".jsonl")) {
			const old = parseTraces(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));

			// (a run can have been kept since the editor opened: it's the newest)
			await changed(uri.with({ "path": `${uri.path}.gz` }), (traces) => traces.reduce((all, run) => withRun(all, run, keep), old));
			await vscode.workspace.fs.delete(uri);
		}
	}
}
