import type { Archive } from "@brianjenkins94/clp";
import type { RunTrace } from "./traces";
import { compact, open } from "@brianjenkins94/clp";
import { GITATTRIBUTES, GITIGNORE, localTracesPath, SILO_DIR, withLines } from "@brianjenkins94/util/silo/layout";
import * as vscode from "vscode";

import { gunzip } from "../../shared/gzip";
import { parseTraces, withRun } from "./traces";

export const rootOf = (): vscode.Uri | undefined => vscode.workspace.workspaceFolders?.[0]?.uri;

async function read(uri: vscode.Uri): Promise<Uint8Array<ArrayBuffer> | undefined> {
	return Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => bytes as Uint8Array<ArrayBuffer>, () => undefined);
}

async function write(uri: vscode.Uri, bytes: Uint8Array): Promise<void> {
	await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, ".."));
	await vscode.workspace.fs.writeFile(uri, bytes);
}

// (as text, a run's values fill the workspace's 512 MB: 195 MB of them is 3.4 MB so)
const COMPACTED = ".clp";
const compacted = (path: string): string => path.replace(/\.jsonl(?:\.gz)?$/u, COMPACTED);
const tracesIn = (root: vscode.Uri, file: string): vscode.Uri => vscode.Uri.joinPath(root, compacted(localTracesPath(file)));

async function readTraces(uri: vscode.Uri): Promise<RunTrace[]> {
	const bytes = await read(uri);

	return bytes === undefined
		? []
		: await (await open(bytes)).records() as unknown as RunTrace[];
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
		await write(uri, await compact(change(await readTraces(uri))));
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

function tracesFolder(): vscode.Uri | undefined {
	const root = rootOf();

	return root === undefined
		? undefined
		: vscode.Uri.joinPath(root, localTracesPath(""), "..");
}

export async function *keptArchives(folder = tracesFolder(), within = ""): AsyncGenerator<{ "file": string; "archive": Archive }> {
	if (folder === undefined) {
		return;
	}

	for (const [name, type] of await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).catch(() => [])) {
		const uri = vscode.Uri.joinPath(folder, name);

		if (type === vscode.FileType.Directory) {
			yield* keptArchives(uri, `${within}${name}/`);
		} else if (name.endsWith(COMPACTED)) {
			yield {
				"file": within + name.slice(0, -COMPACTED.length),
				"archive": await open(await vscode.workspace.fs.readFile(uri) as Uint8Array<ArrayBuffer>)
			};
		}
	}
}

// TODO: Delete this once no browser has traces kept as lines of JSON, zipped or not, as they were until 2026-12-26.
export async function compactKept(keep: number, folder = tracesFolder()): Promise<void> {
	if (folder === undefined) {
		return;
	}

	for (const [name, type] of await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).catch(() => [])) {
		const uri = vscode.Uri.joinPath(folder, name);

		if (type === vscode.FileType.Directory) {
			await compactKept(keep, uri);
		} else if (compacted(name) !== name) {
			const bytes = await vscode.workspace.fs.readFile(uri) as Uint8Array<ArrayBuffer>;
			const old = parseTraces(name.endsWith(".gz")
				? await gunzip(bytes)
				: new TextDecoder().decode(bytes));

			// (a run can have been kept since the editor opened: it's the newest)
			await changed(uri.with({
				"path": compacted(uri.path)
			}), (traces) => traces.reduce((all, run) => withRun(all, run, keep), old));
			await vscode.workspace.fs.delete(uri);
		}
	}
}
