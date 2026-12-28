import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { isEntry } from "@brianjenkins94/util/env";
import { LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { fs as zenfs } from "@zenfs/core";
import { callerFs } from "../../shared/fs-caller";
import * as git from "../git/git-engine";

const fs = callerFs(zenfs, "unpushed");

// The folder of LOCAL_DIR a load leaves: each repository's work, where it had any that wasn't pushed when another was loaded
// over it.
export const UNPUSHED = "unpushed";

// Whose the work of a workspace of no repository is: a name GitHub gives none (F-106).
export const NONE = "@none";

// What of it comes back: the files beside its .git, and those it had deleted.
interface Kept { "files": string[]; "gone": string[] }

export interface Back { "repo": string; "commits": number; "files": number; "paths": string[] }

const folderOf = (root: string, repo: string): string => `${root}/${LOCAL_DIR}/${UNPUSHED}/${repo.toLowerCase()}`;

// (said to the person, so without the stack a log has)
const messageOf = (error: unknown): string => (error instanceof Error
	? error.message
	: String(error));

function copy(from: string, to: string): void {
	fs.mkdirSync(to.slice(0, to.lastIndexOf("/")), { "recursive": true });
	fs.writeFileSync(to, fs.readFileSync(from));
}

// What can't come back, for want of room say, isn't lost: it stays beside what's kept next.
function setAside(folder: string): string {
	const aside = `${folder}@${String(Date.now())}`;

	fs.renameSync(folder, aside);

	return aside;
}

// Before a load clears the workspace: the repository's .git, moved, so its commits, branches, stage and a merge underway are
// as they were, and the files it doesn't hold, copied. One with nothing to push isn't kept: GitHub has it.
// (its answer: whose work it kept, if there was any to keep)
export async function keepUnpushed(vscode: typeof vscodeApi, root: string, parent: Logger): Promise<string | undefined> {
	// (a load can come before the workspace is given the .git it's to have)
	await git.ensureRepo();

	const repo = await git.githubRepo() ?? NONE;

	using span = parent.span("editor.workbench.project.unpushed.keep", { "repo": repo });

	await vscode.workspace.saveAll(false);

	const { staged, unstaged } = await git.status();
	const changed = [
		...new Set([
			...staged,
			...unstaged
		].filter((change) => !git.isSeed(change)).map(({ path }) => path))
	];
	const commits = await git.unpushedCommits();

	if (changed.length === 0 && commits === 0 && await git.mergingIn() === undefined) {
		return undefined;
	}

	const folder = folderOf(root, repo);

	if (fs.existsSync(folder)) {
		setAside(folder);
	}

	const files = changed.filter((path) => fs.existsSync(`${root}/${path}`));

	try {
		for (const path of files) {
			copy(`${root}/${path}`, `${folder}/files/${path}`);
		}

		fs.mkdirSync(folder, { "recursive": true });
		fs.writeFileSync(`${folder}/kept.json`, JSON.stringify({ "files": files, "gone": changed.filter((path) => !files.includes(path)) } satisfies Kept));
		// (last, so a browser closed before it leaves the workspace the repository's)
		fs.renameSync(`${root}/.git`, `${folder}/.git`);
	} catch (error) {
		fs.rmSync(folder, { "recursive": true, "force": true });

		throw new Error(repo === NONE
			? `the files here are in no repository, and they couldn't be kept (${messageOf(error)}), so they're still open.`
			: `${repo} has work that isn't pushed, and it couldn't be kept (${messageOf(error)}), so ${repo} is still open.`, { "cause": error });
	}

	span.info("kept", { "files": changed.length, "commits": commits });

	return repo;
}

// In a workspace a load has cleared, the repository as it was left, in place of its clone, which has no more than GitHub does.
// Undefined where nothing of it was kept.
export async function bringBack(root: string, repo: string, parent: Logger): Promise<Back | undefined> {
	const folder = folderOf(root, repo);

	if (!fs.existsSync(`${folder}/kept.json`) || !fs.existsSync(`${folder}/.git`)) {
		return undefined;
	}

	using span = parent.span("editor.workbench.project.unpushed.back", { "repo": repo });
	const { files, gone } = JSON.parse(fs.readFileSync(`${folder}/kept.json`, "utf8")) as Kept;
	const paths = new Set<string>();

	try {
		for (const path of await git.writeHead(`${folder}/.git`)) {
			paths.add(path);
		}

		for (const path of gone) {
			fs.rmSync(`${root}/${path}`, { "force": true });
			paths.delete(path);
		}

		for (const path of files) {
			copy(`${folder}/files/${path}`, `${root}/${path}`);
			paths.add(path);
		}

		// (last, as it's what makes the workspace the repository's: one cut short before it is brought back again)
		fs.renameSync(`${folder}/.git`, `${root}/.git`);
	} catch (error) {
		// (so the next load is of the clone, not stopped by this again)
		throw new Error(`what of ${repo === NONE
			? "no repository"
			: repo} wasn't pushed couldn't be put back: ${messageOf(error)}. It's still in ${setAside(folder).slice(root.length + 1)}`, { "cause": error });
	}

	fs.rmSync(folder, { "recursive": true });

	const commits = await git.unpushedCommits();

	span.info("back", { "files": files.length + gone.length, "commits": commits });

	return {
		"repo": repo,
		"commits": commits,
		"files": files.length + gone.length,
		"paths": [...paths]
	};
}

const counted = (count: number, what: string): string => `${String(count)} ${what}${count === 1
	? ""
	: "s"}`;

export function saidBack({ repo, commits, files }: Back): string {
	const back = [
		...commits === 0
			? []
			: [counted(commits, "commit")],
		...files === 0
			? []
			: [counted(files, "changed file")]
	].join(" and ");

	if (repo === NONE) {
		return `What's in no repository is as you left it, with ${back}.`;
	}

	return `${repo} is as you left it${back === ""
		? ""
		: `, with ${back} that ${commits + files === 1
			? "isn't"
			: "aren't"} pushed`}.`;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { log } = await import("@brianjenkins94/util/logger");
	const { setConfig } = await import("isomorphic-git");

	const ROOT = "/workspace";
	const saved: boolean[] = [];
	const vscode = {
		"workspace": {
			"saveAll": async (untitled: boolean) => {
				saved.push(untitled);

				return Promise.resolve(true);
			}
		}
	} as unknown as typeof vscodeApi;
	const write = (path: string, text: string): void => {
		fs.mkdirSync(`${ROOT}/${path}`.slice(0, `${ROOT}/${path}`.lastIndexOf("/")), { "recursive": true });
		fs.writeFileSync(`${ROOT}/${path}`, text);
	};
	const read = (path: string): string | undefined => (fs.existsSync(`${ROOT}/${path}`)
		? fs.readFileSync(`${ROOT}/${path}`, "utf8")
		: undefined);
	// (as a load does, leaving what's kept)
	const clear = (): void => {
		for (const name of fs.readdirSync(ROOT).filter((each) => each !== ".silo")) {
			fs.rmSync(`${ROOT}/${name}`, { "recursive": true });
		}
	};

	// a repository GitHub has whole: nothing of it is kept
	fs.mkdirSync(ROOT, { "recursive": true });
	await git.ensureRepo();
	await setConfig({
		"fs": fs,
		"dir": ROOT,
		"path": "remote.origin.url",
		"value": "https://github.com/ann/app.git"
	});
	write("a.txt", "a\n");
	write("src/b.txt", "b\n");
	write("c.txt", "c\n");

	const { "oid": pushed } = await git.commitAll("First");

	write(".git/refs/remotes/origin/main", `${pushed}\n`);
	await keepUnpushed(vscode, ROOT, log);
	assert.equal(fs.existsSync(`${ROOT}/.git`), true);
	assert.equal(await bringBack(ROOT, "ann/app", log), undefined);

	// a commit, a stage, an edit past it, a new file and a deletion: each comes back, and as what it was
	write("a.txt", "a, committed\n");
	await git.commitAll("Second, unpushed");
	write("src/b.txt", "b, staged\n");
	await git.stagePaths(["src/b.txt"]);
	write("src/b.txt", "b, staged, then edited\n");
	write("new/d.txt", "d\n");
	fs.unlinkSync(`${ROOT}/c.txt`);

	const [before, commits] = [await git.status(), await git.history()];

	await keepUnpushed(vscode, ROOT, log);
	assert.deepEqual(saved, [false, false], "what's unsaved in an editor is saved first");
	assert.equal(fs.existsSync(`${ROOT}/.git`), false);
	clear();

	const back = await bringBack(ROOT, "Ann/App", log);

	assert.deepEqual(await git.status(), before);
	assert.deepEqual(await git.history(), commits);
	assert.deepEqual([read("a.txt"), read("src/b.txt"), read("new/d.txt"), read("c.txt")], ["a, committed\n", "b, staged, then edited\n", "d\n", undefined]);
	assert.equal(saidBack(back), "Ann/App is as you left it, with 1 commit and 3 changed files that aren't pushed.");
	assert.deepEqual(back.paths.toSorted(), [".gitignore", "a.txt", "new/d.txt", "src/b.txt"]);
	assert.equal(await bringBack(ROOT, "ann/app", log), undefined, "it came back once");

	// one that can't be put back is said and left where it is, and doesn't stop the next load
	write("a.txt", "a, edited\n");
	await keepUnpushed(vscode, ROOT, log);
	clear();

	const [kept] = [`${ROOT}/${LOCAL_DIR}/${UNPUSHED}/ann/app`];

	fs.renameSync(`${kept}/files`, `${kept}/moved`);
	await assert.rejects(bringBack(ROOT, "ann/app", log), /couldn't be put back[\s\S]*still in \.silo\/local\/unpushed\/ann\/app@\d+$/u);
	clear();
	assert.equal(await bringBack(ROOT, "ann/app", log), undefined);

	const [aside] = fs.readdirSync(`${ROOT}/${LOCAL_DIR}/${UNPUSHED}/ann`);

	fs.renameSync(`${ROOT}/${LOCAL_DIR}/${UNPUSHED}/ann/${aside}`, kept);
	fs.renameSync(`${kept}/moved`, `${kept}/files`);
	await bringBack(ROOT, "ann/app", log);
	assert.equal(read("a.txt"), "a, edited\n");
	await git.discardFile("a.txt");

	// commits on a branch that isn't the one checked out are work too
	await git.discardFile("src/b.txt");
	await git.commitAll("Third, unpushed");
	assert.equal(await git.unpushedCommits(), 2);
	await git.switchBranch("aside", true);
	write("e.txt", "e\n");
	await git.commitAll("Aside");
	assert.equal(await git.unpushedCommits(), 3);

	// what's in no repository is kept as a repository's is, and apart from it
	clear();
	assert.equal(await keepUnpushed(vscode, ROOT, log), undefined, "nothing was written");
	clear();
	write("mine.txt", "mine\n");
	assert.equal(await keepUnpushed(vscode, ROOT, log), NONE);
	clear();
	assert.equal(await bringBack(ROOT, "ann/app", log), undefined);
	assert.equal(saidBack(await bringBack(ROOT, NONE, log)), "What's in no repository is as you left it, with 1 changed file.");
	assert.equal(read("mine.txt"), "mine\n");
}
