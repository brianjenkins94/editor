import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { clone, commit, currentBranch, fastForward, findRoot, getConfig, push, readBlob, resolveRef, setConfig } from "isomorphic-git";
import { LOCAL, localHttp } from "./http-backend";

// git in a repository other than the workspace's, as a program's test makes one and pushes between them: a remote is a
// path, reached through http-backend (D-46).

export type Where = { "dir": string } | { "gitdir": string };

// A path, as the directory it's given in resolves it.
export function absolute(cwd: string, path: string): string {
	const parts: string[] = [];

	for (const part of (path.startsWith("/")
		? path
		: `${cwd}/${path}`).split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part !== "" && part !== ".") {
			parts.push(part);
		}
	}

	return "/" + parts.join("/");
}

// The repository --git-dir names, or the one the directory is in.
export async function repositoryOf(cwd: string, gitdir?: string): Promise<Where> {
	return gitdir === undefined
		? { "dir": await findRoot({ "fs": fs, "filepath": cwd }) }
		: {
				"gitdir": absolute(cwd, gitdir)
			};
}

export async function revParse(where: Where, rev: string): Promise<string> {
	return resolveRef({ "fs": fs, ...where, "ref": rev });
}

// A file as a commit has it, named as <rev>:<path>.
export async function showBlob(where: Where, object: string): Promise<Uint8Array> {
	const split = object.indexOf(":");

	if (split === -1) {
		throw new Error("Not yet implemented.");
	}

	return (await readBlob({
		"fs": fs,
		...where,
		"oid": await revParse(where, object.slice(0, split)),
		"filepath": object.slice(split + 1)
	})).blob;
}

// (where a remote's path is reached)
async function remoteOf(dir: string, remote: string): Promise<string> {
	const url = await getConfig({ "fs": fs, "dir": dir, "path": `remote.${remote}.url` }) as string | undefined;

	if (url === undefined) {
		throw new Error(`'${remote}' does not appear to be a git repository`);
	}

	if (!url.startsWith("/")) {
		throw new Error(`'${url}' isn't a path: outside the workspace, a remote is a repository here`);
	}

	return LOCAL + url;
}

export async function cloneFrom(path: string, dir: string): Promise<void> {
	await clone({
		"fs": fs,
		"http": localHttp,
		"dir": dir,
		"url": LOCAL + path
	});
	await setConfig({
		"fs": fs,
		"dir": dir,
		"path": "remote.origin.url",
		"value": path
	});
}

// What's staged, committed by who the environment says, as git's GIT_AUTHOR_* and GIT_COMMITTER_* do, else the
// repository's user.
export async function commitHere(dir: string, message: string, env: Record<string, string | undefined>): Promise<{ "oid": string; "branch": string }> {
	const named = async (who: "AUTHOR" | "COMMITTER") => ({
		"name": env[`GIT_${who}_NAME`] ?? await getConfig({ "fs": fs, "dir": dir, "path": "user.name" }) as string | undefined,
		"email": env[`GIT_${who}_EMAIL`] ?? await getConfig({ "fs": fs, "dir": dir, "path": "user.email" }) as string | undefined
	});
	const author = await named("AUTHOR");

	if (author.name === undefined || author.email === undefined) {
		throw new Error("Author identity unknown: set GIT_AUTHOR_NAME and GIT_AUTHOR_EMAIL, or user.name and user.email");
	}

	return {
		"oid": await commit({
			"fs": fs,
			"dir": dir,
			"message": message,
			"author": author,
			"committer": await named("COMMITTER")
		}),
		"branch": await currentBranch({ "fs": fs, "dir": dir }) || "HEAD"
	};
}

// The branch (the current one) brought up to the remote's, if that's a fast-forward.
export async function pullFastForward(dir: string, remote: string, branch?: string): Promise<void> {
	await fastForward({
		"fs": fs,
		"http": localHttp,
		"dir": dir,
		"url": await remoteOf(dir, remote),
		"remote": remote,
		...branch === undefined
			? {}
			: { "ref": branch },
		"singleBranch": true
	});
}

export async function pushTo(dir: string, remote: string, branch?: string, force = false): Promise<{ "ok": boolean; "ref": string; "error"?: string }> {
	const ref = branch ?? await currentBranch({ "fs": fs, "dir": dir }) as string;
	const pushed = await push({
		"fs": fs,
		"http": localHttp,
		"dir": dir,
		"url": await remoteOf(dir, remote),
		"remote": remote,
		"ref": ref,
		"force": force
	});

	return {
		"ok": pushed.ok,
		"ref": ref,
		...pushed.error === undefined || pushed.error === null
			? {}
			: { "error": pushed.error }
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { add, init } = await import("isomorphic-git");

	const env = {
		"GIT_AUTHOR_NAME": "them",
		"GIT_AUTHOR_EMAIL": "them@localhost",
		"GIT_COMMITTER_NAME": "them",
		"GIT_COMMITTER_EMAIL": "them@localhost"
	};
	const committed = async (dir: string, file: string, text: string) => {
		await fs.promises.writeFile(`${dir}/${file}`, text);
		await add({ "fs": fs, "dir": dir, "filepath": file });

		return (await commitHere(dir, file, env)).oid;
	};

	await init({
		"fs": fs,
		"gitdir": "/remote/repo.git",
		"bare": true,
		"defaultBranch": "main"
	});
	await init({ "fs": fs, "dir": "/work", "defaultBranch": "main" });
	await setConfig({
		"fs": fs,
		"dir": "/work",
		"path": "remote.origin.url",
		"value": "/remote/repo.git"
	});
	await setConfig({
		"fs": fs,
		"dir": "/work",
		"path": "remote.origin.fetch",
		"value": "+refs/heads/*:refs/remotes/origin/*"
	});

	// A push to an empty repository at a path makes its branch there, as git-push.ts's test reads it back.
	const first = await committed("/work", "a.txt", "one\n");

	assert.deepEqual(await pushTo("/work", "origin"), { "ok": true, "ref": "main" });
	assert.equal(await revParse(await repositoryOf("/", "/remote/repo.git"), "main"), first);
	assert.equal(new TextDecoder().decode(await showBlob({ "gitdir": "/remote/repo.git" }, "main:a.txt")), "one\n");

	// A clone of it has what was pushed, and its remote is the path; what it pushes, a pull brings in as a fast-forward.
	await cloneFrom("/remote/repo.git", "/copy");
	assert.equal(await fs.promises.readFile("/copy/a.txt", "utf8"), "one\n");
	assert.equal(await getConfig({ "fs": fs, "dir": "/copy", "path": "remote.origin.url" }), "/remote/repo.git");
	await committed("/copy", "b.txt", "two\n");
	assert.equal((await pushTo("/copy", "origin")).ok, true);
	await pullFastForward("/work", "origin");
	assert.equal(await fs.promises.readFile("/work/b.txt", "utf8"), "two\n");
}
