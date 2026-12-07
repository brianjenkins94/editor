import { execFileSync } from "node:child_process";
// eslint-disable-next-line ts/no-restricted-imports -- isomorphic-git takes Node's own fs (its promises and callbacks), which util/fs isn't
import * as nodeFs from "node:fs";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";

// `git <args>`, or false where nothing can be spawned (ENOSYS: the editor). Git's own failure is thrown.
function spawned(repo: string, args: string[]): boolean {
	try {
		execFileSync("git", args, { "cwd": repo });

		return true;
	} catch (error) {
		if ((error as { "code"?: string }).code === "ENOSYS") {
			return false;
		}

		throw error;
	}
}

// A repository made of the folder's files, all of them added: where git can't be spawned, through isomorphic-git, over
// node:fs (in the editor, the workspace).
async function initRepo(repo: string): Promise<void> {
	if (spawned(repo, ["init", "--quiet"])) {
		spawned(repo, [
			"-c",
			"core.autocrlf=false",
			"add",
			"--all"
		]);

		return;
	}

	const loaded = await import("isomorphic-git");
	const git = (loaded as unknown as { "default"?: typeof loaded }).default ?? loaded;

	await git.init({ "fs": nodeFs, "dir": repo });
	await git.add({ "fs": nodeFs, "dir": repo, "filepath": "." });
}

// Problems as a test holds them: all but each one's message, which says it in words that nothing reads, so rewording it
// breaks no test.
export function unworded<T extends { "message": string }>(problems: T | T[]) {
	const without = (problem: T) => Object.fromEntries(Object.entries(problem).filter(([name]) => name !== "message"));

	return Array.isArray(problems)
		? problems.map(without)
		: without(problems);
}

export async function withRepo(files: Record<string, unknown>, run: (repo: string) => unknown) {
	const repo = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-"));

	try {
		for (const [file, contents] of Object.entries(files)) {
			await fs.mkdir(path.join(repo, path.dirname(file)), { "recursive": true });
			await fs.writeFile(path.join(repo, file), typeof contents === "string"
				? contents
				: JSON.stringify(contents, undefined, 2) + "\n");
		}

		await initRepo(repo);
		await run(repo);
	} finally {
		await fs.rm(repo, { "force": true, "recursive": true });
	}
}
