import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { clone, commit, currentBranch, expandOid, fastForward, findRoot, getConfig, getConfigAll, push, readBlob, readCommit, resolveRef, setConfig, TREE, walk } from "isomorphic-git";
import { resolvePosix } from "../../paths";
import { LOCAL, localHttp } from "./http-backend";

// git in a repository other than the workspace's, as a program's test makes one and pushes between them: a remote is a
// path, reached through http-backend (D-46).

export type Where = { "dir": string } | { "gitdir": string };

// The repository --git-dir names, or the one the directory is in.
export async function repositoryOf(cwd: string, gitdir?: string): Promise<Where> {
	return gitdir === undefined
		? { "dir": await findRoot({ "fs": fs, "filepath": cwd }) }
		: {
				"gitdir": resolvePosix(cwd, gitdir)
			};
}

// The commit a name says: a branch, origin's, a tag, HEAD, an oid or how it begins, and ~n or ^ back from one.
export async function revParse(where: Where, rev: string): Promise<string> {
	const { name, back } = /^(?<name>.*?)(?<back>(?:~\d*|\^)*)$/su.exec(rev).groups;
	let oid = await resolveRef({ "fs": fs, ...where, "ref": name }).catch(async (error: unknown) => {
		if (!/^[\da-f]{4,40}$/u.test(name)) {
			throw error;
		}

		return expandOid({ "fs": fs, ...where, "oid": name });
	});

	for (const step of back.match(/~\d*|\^/gu) ?? []) {
		for (let count = Number(step.slice(1) || 1); count > 0; count -= 1) {
			[oid] = (await readCommit({ "fs": fs, ...where, "oid": oid })).commit.parent;

			if (oid === undefined) {
				throw new Error(`ambiguous argument '${rev}': its history doesn't go back that far`);
			}
		}
	}

	return oid;
}

export interface Change { "path": string; "contents": () => Promise<{ "before": string; "after": string }> }

// The files a commit changed from its first parent, or every file it has, when it's the first. Undefined where the
// parent isn't in the clone, so what changed isn't known.
export async function changesIn(where: Where, oid: string): Promise<Change[] | undefined> {
	const [parent] = (await readCommit({ "fs": fs, ...where, "oid": oid })).commit.parent;

	if (parent !== undefined && !await readCommit({ "fs": fs, ...where, "oid": parent }).then(() => true, () => false)) {
		return undefined;
	}

	const changes: Change[] = [];

	await walk({
		"fs": fs,
		...where,
		"trees": [oid, parent].filter((each) => each !== undefined).map((each) => TREE({ "ref": each })),
		"map": async (path, [after, before]) => {
			if (path !== "." && await after?.oid() === await before?.oid() && await after?.mode() === await before?.mode()) {
				return null;
			}

			const [is, was] = [await after?.type(), await before?.type()];

			if (is === "blob" || was === "blob") {
				changes.push({
					"path": path,
					"contents": async () => ({
						"before": was === "blob"
							? new TextDecoder().decode(await before.content() as Uint8Array)
							: "",
						"after": is === "blob"
							? new TextDecoder().decode(await after.content() as Uint8Array)
							: ""
					})
				});
			}

			return true;
		}
	});

	return changes;
}

// A file as a commit has it, named as <rev>:<path>.
export async function showBlob(where: Where, object: string): Promise<Uint8Array> {
	const split = object.indexOf(":");

	return (await readBlob({
		"fs": fs,
		...where,
		"oid": await revParse(where, object.slice(0, split)),
		"filepath": object.slice(split + 1)
	})).blob;
}

// What a repository's config sets, each by its name as git gives one: remote.origin.url. (isomorphic-git reads a value by
// its name, and doesn't say which names there are)
export async function settingsOf(where: Where): Promise<{ "name": string; "value": string }[]> {
	const file = `${"gitdir" in where
		? where.gitdir
		: where.dir + "/.git"}/config`;
	const names = new Set<string>();
	let section = "";

	for (const line of (await fs.promises.readFile(file, "utf8")).split("\n")) {
		const header = /^\s*\[(?<name>[\w.-]+)(?:\s+"(?<within>.*)")?\]/u.exec(line);
		const key = /^\s*(?<key>[a-z][\da-z-]*)\s*(?:=|$)/iu.exec(line);

		if (header !== null) {
			section = [
				header.groups["name"].toLowerCase(),
				header.groups["within"]
			].filter((each) => each !== undefined).join(".");
		} else if (key !== null) {
			names.add(`${section}.${key.groups["key"].toLowerCase()}`);
		}
	}

	const settings: { "name": string; "value": string }[] = [];

	for (const name of names) {
		for (const value of await getConfigAll({ "fs": fs, ...where, "path": name })) {
			settings.push({
				"name": name,
				"value": String(value)
			});
		}
	}

	return settings;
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

	// What's set is listed as git names it, what's between a section and its setting kept as it is.
	await setConfig({
		"fs": fs,
		"dir": "/work",
		"path": "branch.Feature/v1.2.remote",
		"value": "origin"
	});
	assert.deepEqual((await settingsOf({ "dir": "/work" })).filter(({ name }) => !name.startsWith("core.")), [
		{ "name": "remote.origin.fetch", "value": "+refs/heads/*:refs/remotes/origin/*" },
		{ "name": "remote.origin.url", "value": "/remote/repo.git" },
		{ "name": "branch.Feature/v1.2.remote", "value": "origin" }
	]);

	// A push to an empty repository at a path makes its branch there, as git-push.ts's test reads it back.
	const first = await committed("/work", "a.txt", "one\n");

	assert.deepEqual(await pushTo("/work", "origin"), { "ok": true, "ref": "main" });
	assert.equal(await revParse(await repositoryOf("/", "/remote/repo.git"), "main"), first);
	assert.equal(new TextDecoder().decode(await showBlob({ "gitdir": "/remote/repo.git" }, "main:a.txt")), "one\n");

	// A commit says what it changed, from the one before; it's named as git names one.
	const second = await committed("/work", "a.txt", "one\nmore\n");
	const [change] = await changesIn({ "dir": "/work" }, second);

	assert.deepEqual([change.path, await change.contents()], [
		"a.txt",
		{ "before": "one\n", "after": "one\nmore\n" }
	]);
	assert.deepEqual((await changesIn({ "dir": "/work" }, first)).map(({ path }) => path), ["a.txt"]);
	assert.deepEqual(await Promise.all([
		"HEAD~1",
		"main^",
		first.slice(0, 7),
		"origin/main"
	].map((rev) => revParse({ "dir": "/work" }, rev))), [
		first,
		first,
		first,
		first
	]);
	assert.equal((await pushTo("/work", "origin")).ok, true);

	// A clone of it has what was pushed, and its remote is the path; what it pushes, a pull brings in as a fast-forward.
	await cloneFrom("/remote/repo.git", "/copy");
	assert.equal(await fs.promises.readFile("/copy/a.txt", "utf8"), "one\nmore\n");
	assert.equal(await getConfig({ "fs": fs, "dir": "/copy", "path": "remote.origin.url" }), "/remote/repo.git");
	await committed("/copy", "b.txt", "two\n");
	assert.equal((await pushTo("/copy", "origin")).ok, true);
	await pullFastForward("/work", "origin");
	assert.equal(await fs.promises.readFile("/work/b.txt", "utf8"), "two\n");
}
