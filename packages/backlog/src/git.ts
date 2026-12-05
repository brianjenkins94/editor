import type { Logger } from "@brianjenkins94/util/logger";
import { execFileSync } from "node:child_process";
// eslint-disable-next-line ts/no-restricted-imports -- isomorphic-git takes Node's own fs (its promises and callbacks), which util/fs isn't
import * as nodeFs from "node:fs";
import { log } from "@brianjenkins94/util/logger";

// `git <args>`'s output, or undefined where nothing can be spawned (ENOSYS: the editor). Git's own failure is thrown.
function spawned(repo: string, args: string[]): string | undefined {
	try {
		return execFileSync("git", args, { "cwd": repo, "encoding": "utf8", "maxBuffer": 1 << 28 });
	} catch (error) {
		if ((error as { "code"?: string }).code === "ENOSYS") {
			return undefined;
		}

		throw error;
	}
}

// Where git can't be spawned, isomorphic-git reads the repository's own .git, through node:fs: in the editor, the
// workspace.
async function isomorphicGit(): Promise<typeof import("isomorphic-git")> {
	const loaded = await import("isomorphic-git");

	return (loaded as unknown as { "default"?: typeof loaded }).default ?? loaded;
}

// What git tracks, by its paths from the repository's top, in the index's order.
export async function filesOf(repo: string, parent: Logger = log): Promise<string[]> {
	using span = parent.span("backlog.git.files", { "repo": repo });

	const listed = spawned(repo, ["ls-files"]);

	if (listed !== undefined) {
		return listed.split("\n").filter((file) => file !== "");
	}

	return await (await isomorphicGit()).listFiles({ "fs": nodeFs, "dir": repo });
}

// A repository made of the folder's files, all of them added, as a test makes one.
export async function initRepo(repo: string): Promise<void> {
	if (spawned(repo, ["init", "--quiet"]) !== undefined) {
		spawned(repo, [
			"-c",
			"core.autocrlf=false",
			"add",
			"--all"
		]);

		return;
	}

	const git = await isomorphicGit();

	await git.init({ "fs": nodeFs, "dir": repo });
	await git.add({ "fs": nodeFs, "dir": repo, "filepath": "." });
}
