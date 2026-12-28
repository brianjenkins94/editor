import type * as vscodeApi from "vscode";
import { LOADING } from "@brianjenkins94/editor-api/git";
import { isEntry } from "@brianjenkins94/util/env";
import { LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { fs as zenfs } from "@zenfs/core";
import { callerFs } from "../../shared/fs-caller";
import * as git from "../git/git-engine";
import { NONE, UNPUSHED } from "./unpushed";

const fs = callerFs(zenfs, "elsewhere");

// The folder of LOCAL_DIR that holds what this machine keeps of each repository that isn't the one loaded.
const ELSEWHERE = "elsewhere";

// What of LOCAL_DIR is every repository's, so a load leaves it.
export const EVERY_REPOSITORYS = new Set([ELSEWHERE, UNPUSHED]);

const localOf = (root: string): string => `${root}/${LOCAL_DIR}`;
const folderOf = (root: string, repo: string): string => `${localOf(root)}/${ELSEWHERE}/${repo.toLowerCase()}`;

// (each moved by its name, so it takes no room, and one cut short leaves the rest to be moved next time; and by VS Code, so
// what lists runs sees them go and come)
async function moveAll(vscode: typeof vscodeApi, from: string, to: string): Promise<void> {
	for (const name of fs.existsSync(from)
		? fs.readdirSync(from)
		: []) {
		if (!EVERY_REPOSITORYS.has(name) && !LOADING.endsWith(`/${name}`)) {
			fs.mkdirSync(to, { "recursive": true });
			await vscode.workspace.fs.rename(vscode.Uri.file(`${from}/${name}`), vscode.Uri.file(`${to}/${name}`), { "overwrite": true });
		}
	}
}

// Whose the workspace is: one whose load was cut short is named by the mark that load left.
export async function repositoryThere(root: string): Promise<string> {
	const mark = `${root}/${LOADING}`;
	const repo = fs.existsSync(mark)
		? fs.readFileSync(mark, "utf8")
		: await git.githubRepo();

	return repo === undefined || repo === ""
		? NONE
		: repo;
}

// Before a load clears the workspace: what this machine keeps of the repository there, its runs and what they reached, goes
// where it's found again.
export async function keepLocal(vscode: typeof vscodeApi, root: string, repo: string): Promise<void> {
	await moveAll(vscode, localOf(root), folderOf(root, repo));
}

export async function bringLocalBack(vscode: typeof vscodeApi, root: string, repo: string): Promise<void> {
	await moveAll(vscode, folderOf(root, repo), localOf(root));
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { setConfig } = await import("isomorphic-git");

	const ROOT = "/workspace";
	const LOCAL = localOf(ROOT);
	const vscode = {
		"Uri": {
			"file": (path: string) => ({ "path": path })
		},
		"workspace": {
			"fs": {
				"rename": async (from: { "path": string }, to: { "path": string }) => fs.promises.rename(from.path, to.path)
			}
		}
	} as unknown as typeof vscodeApi;
	const write = (path: string, text: string): void => {
		fs.mkdirSync(path.slice(0, path.lastIndexOf("/")), { "recursive": true });
		fs.writeFileSync(path, text);
	};
	const kept = (): string[] => fs.readdirSync(LOCAL).filter((name) => !EVERY_REPOSITORYS.has(name)).toSorted();
	const bound = async (repo: string): Promise<void> => setConfig({
		"fs": fs,
		"dir": ROOT,
		"path": "remote.origin.url",
		"value": `https://github.com/${repo}.git`
	});

	fs.mkdirSync(ROOT, { "recursive": true });
	await git.ensureRepo();
	await bound("Ann/App");
	write(`${LOCAL}/raw/ann.jsonl`, "{\"id\":\"1\"}\n");
	write(`${LOCAL}/evidence/ann/a.ts.jsonl`, "{}\n");
	write(`${LOCAL}/${UNPUSHED}/ann/app/kept.json`, "{}");

	// Another's in its place has none of its runs, and what isn't pushed stays where it's looked for.
	await keepLocal(vscode, ROOT, await repositoryThere(ROOT));
	assert.deepEqual(kept(), []);
	assert.equal(fs.existsSync(`${LOCAL}/${UNPUSHED}/ann/app/kept.json`), true);
	await bound("ann/other");
	await bringLocalBack(vscode, ROOT, "ann/other");
	assert.deepEqual(kept(), []);
	write(`${LOCAL}/raw/ann.jsonl`, "{\"id\":\"2\"}\n");

	// Loaded again, each has its own, whichever way its name is written.
	await keepLocal(vscode, ROOT, await repositoryThere(ROOT));
	await bringLocalBack(vscode, ROOT, "ann/app");
	assert.deepEqual(kept(), ["evidence", "raw"]);
	assert.equal(fs.readFileSync(`${LOCAL}/raw/ann.jsonl`, "utf8"), "{\"id\":\"1\"}\n");

	// A load cut short once they were back: they're still that repository's, though the workspace is no one's.
	write(`${ROOT}/${LOADING}`, "ann/app");
	await keepLocal(vscode, ROOT, await repositoryThere(ROOT));
	fs.unlinkSync(`${ROOT}/${LOADING}`);
	await bringLocalBack(vscode, ROOT, "ann/other");
	assert.equal(fs.readFileSync(`${LOCAL}/raw/ann.jsonl`, "utf8"), "{\"id\":\"2\"}\n");
	await keepLocal(vscode, ROOT, await repositoryThere(ROOT));
	await bringLocalBack(vscode, ROOT, "ann/app");
	assert.equal(fs.readFileSync(`${LOCAL}/raw/ann.jsonl`, "utf8"), "{\"id\":\"1\"}\n");
}
