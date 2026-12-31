import type { Juvy } from "@brianjenkins94/util/juvy";
import type { ResolvedCommandContext } from "just-bash/browser";
import type { CommandHost, CommandResult, Handler } from "../../catalog";
import type { Change, Where } from "./elsewhere";
import { requestOnce } from "@brianjenkins94/hub";
import { fs as zenfs } from "@zenfs/core";
import { findRoot, add as gitAdd, init, listFiles, readCommit, setConfig, version } from "isomorphic-git";
import * as engine from "../../../git/git-engine";
import { unifiedDiff } from "../../../git/git-service";
import { fromBytes, toBytes } from "../../bytes";
import { resolvePosix } from "../../paths";
import { changesIn, cloneFrom, commitHere, pullFastForward, pushTo, repositoryOf, revParse, settingsOf, showBlob } from "./elsewhere";
import { httpBackend } from "./http-backend";

type Result = CommandResult;

const ROOT = "/workspace";
const ok = (stdout: string): Result => ({ "stdout": stdout, "stderr": "", "exitCode": 0 });
const fail = (stderr: string, exitCode = 1): Result => ({ "stdout": "", "stderr": stderr + "\n", "exitCode": exitCode });

// What -c sets that this git takes: the line endings it already leaves alone.
const SETTINGS = new Set(["core.autocrlf=false"]);

// What works in a repository other than the workspace's, as a program's tests make one (D-46).
const ANYWHERE = new Set([
	"version",
	"init",
	"ls-files",
	"add",
	"http-backend",
	"clone",
	"config",
	"rev-parse",
	"show"
]);

// What a command is run with, as git reads its GIT_* variables.
function environment(ctx: ResolvedCommandContext): Record<string, string> {
	return {
		...Object.fromEntries(ctx.env),
		...ctx.exportedEnv
	};
}

// commit, pull and push in a repository other than the workspace's, whose remote is a repository at a path (D-46).
const ELSEWHERE: Record<string, Handler> = {
	"commit": async (config, ctx) => {
		const message = config.get("message") as string;

		if (message === "") {
			return fail("git: commit needs a message here (-m \"…\") — there's no editor to write one in");
		}

		if (config.get("all") === true || config.get("amend") === true) {
			throw new Error("Not yet implemented.");
		}

		const { oid, branch } = await commitHere(await findRoot({ "fs": zenfs, "filepath": ctx.cwd }), message, environment(ctx));

		return ok(config.get("quiet") === true
			? ""
			: `[${branch} ${oid.slice(0, 7)}] ${message.split("\n")[0]}\n`);
	},
	"pull": async (config, ctx) => {
		if (config.get("ffOnly") !== true) {
			throw new Error("Not yet implemented.");
		}

		const branch = config.get("branch") as string;

		await pullFastForward(await findRoot({ "fs": zenfs, "filepath": ctx.cwd }), config.get("remote") as string, branch === ""
			? undefined
			: branch);

		return ok("");
	},
	"push": async (config, ctx) => {
		const remote = config.get("remote") as string;
		const branch = config.get("branch") as string;
		const pushed = await pushTo(await findRoot({ "fs": zenfs, "filepath": ctx.cwd }), remote, branch === ""
			? undefined
			: branch, config.get("force") === true);

		if (!pushed.ok) {
			return fail(`To ${remote}\n ! [rejected]        ${pushed.ref} -> ${pushed.ref} (${pushed.error ?? "refused"})\nerror: failed to push some refs to '${remote}'`);
		}

		return {
			"stdout": "",
			"stderr": config.get("quiet") === true
				? ""
				: `To ${remote}\n   ${pushed.ref} -> ${pushed.ref}\n`,
			"exitCode": 0
		};
	}
};

function inRepo(cwd: string, path: string): string | undefined {
	const resolved = resolvePosix(cwd, path);

	if (resolved === ROOT) {
		return "";
	}

	return resolved.startsWith(ROOT + "/")
		? resolved.slice(ROOT.length + 1)
		: undefined;
}

// The files a repository tracks under the directory, by their paths from it, as git ls-files lists them.
async function lsFiles(cwd: string): Promise<Result> {
	const dir = await findRoot({ "fs": zenfs, "filepath": cwd });
	const under = cwd === dir
		? ""
		: cwd.slice(dir.length + 1) + "/";

	return ok((await listFiles({ "fs": zenfs, "dir": dir })).filter((file) => file.startsWith(under)).map((file) => file.slice(under.length) + "\n").join(""));
}

const under = (file: string, path: string): boolean => path === "" || file === path || file.startsWith(path + "/");

const VERBS = { "A": "new file", "M": "modified", "D": "deleted" } as const;

async function status(config: Juvy): Promise<Result> {
	const { staged, unstaged } = await engine.status();
	const untracked = unstaged.filter((change) => change.status === "A" && !staged.some((each) => each.path === change.path));
	const changed = unstaged.filter((change) => !untracked.includes(change));

	if (config.get("short") === true) {
		const paths = [
			...new Set([
				...staged,
				...changed
			].map((change) => change.path))
		].sort();

		return ok([
			...paths.map((path) => `${staged.find((each) => each.path === path)?.status ?? " "}${changed.find((each) => each.path === path)?.status ?? " "} ${path}`),
			...untracked.map((change) => `?? ${change.path}`)
		].map((line) => line + "\n").join(""));
	}

	const lines = [`On branch ${(await engine.branches()).current ?? "(no branch)"}`];

	if (staged.length > 0) {
		lines.push("Changes to be committed:", "  (use \"git restore --staged <file>...\" to unstage)", ...staged.map((change) => `\t${(VERBS[change.status] + ":").padEnd(12)}${change.path}`), "");
	}

	if (changed.length > 0) {
		lines.push("Changes not staged for commit:", "  (use \"git add <file>...\" to update what will be committed)", ...changed.map((change) => `\t${(VERBS[change.status] + ":").padEnd(12)}${change.path}`), "");
	}

	if (untracked.length > 0) {
		lines.push("Untracked files:", "  (use \"git add <file>...\" to include in what will be committed)", ...untracked.map((change) => `\t${change.path}`), "");
	}

	if (await engine.mergingIn() !== undefined) {
		lines.splice(1, 0, "You have unmerged paths.", "  (fix conflicts and run \"git commit\")", "  (use \"git merge --abort\" to abort the merge)", "");
	}

	if (staged.length + changed.length + untracked.length === 0) {
		lines.push("nothing to commit, working tree clean");
	}

	return ok(lines.join("\n").replace(/\n?$/u, "\n"));
}

const NOT_KNOWN = "(what it changed isn't known here: the clone's history ends at it. git fetch --deepen=1 brings the commit before)\n";

// (git apply takes a file as made or deleted only where the diff says so)
function modeOf(patch: string): string {
	if (patch.startsWith("--- /dev/null\n")) {
		return "new file mode 100644\n";
	}

	return /^--- .*\n\+\+\+ \/dev\/null\n/u.test(patch)
		? "deleted file mode 100644\n"
		: "";
}

// What changed, as it's asked for: each file's diff, or its name, or how many of its lines did.
async function shownAs(config: Juvy, changes: Change[]): Promise<string> {
	const sorted = changes.toSorted((left, right) => left.path.localeCompare(right.path));

	if (config.get("nameOnly") === true) {
		return sorted.map(({ path }) => path + "\n").join("");
	}

	const patches: { "path": string; "patch": string }[] = [];

	for (const { path, contents } of sorted) {
		const { before, after } = await contents();

		patches.push({
			"path": path,
			"patch": before.includes("\0") || after.includes("\0")
				? `Binary files a/${path} and b/${path} differ\n`
				: unifiedDiff(path, before, after)
		});
	}

	if (config.get("stat") !== true) {
		return patches.map(({ path, patch }) => (patch === ""
			? ""
			: `diff --git a/${path} b/${path}\n${modeOf(patch)}${patch}`)).join("");
	}

	const counts = patches.map(function({ path, patch }) {
		const lines = patch.split("\n");
		const from = lines.findIndex((line) => line.startsWith("@@"));
		const body = from === -1
			? []
			: lines.slice(from);

		return {
			"path": path,
			"added": body.filter((line) => line.startsWith("+")).length,
			"removed": body.filter((line) => line.startsWith("-")).length,
			"said": from === -1 && patch !== ""
				? patch.startsWith("Binary")
					? "Bin"
					: "too many to count"
				: undefined
		};
	});
	const width = Math.max(0, ...counts.map(({ path }) => path.length));
	const total = (kind: "added" | "removed"): number => counts.reduce((sum, each) => sum + each[kind], 0);

	return counts.map(({ path, added, removed, said }) => ` ${path.padEnd(width)} | ${said ?? `${String(added + removed)} ${"+".repeat(Math.min(added, 20))}${"-".repeat(Math.min(removed, 20))}`.trimEnd()}\n`).join("")
		+ (counts.length === 0
			? ""
			: ` ${String(counts.length)} file${counts.length === 1
				? ""
				: "s"} changed, ${String(total("added"))} insertions(+), ${String(total("removed"))} deletions(-)\n`);
}

const headed = (entry: engine.LogEntry): string => `commit ${entry.oid}\nAuthor: ${entry.author.name} <${entry.author.email}>\nDate:   ${new Date(entry.author.timestamp * 1000).toString()}\n\n${entry.message.trimEnd().split("\n").map((line) => "    " + line).join("\n")}\n`;

async function show(config: Juvy, where: Where, cwd: string): Promise<Result> {
	const object = config.get("object") as string || "HEAD";

	if (object.includes(":")) {
		return {
			"stdout": fromBytes(await showBlob(where, object)),
			"stderr": "",
			"exitCode": 0,
			"stdoutKind": "bytes"
		};
	}

	const oid = await revParse(where, object);
	const { commit } = await readCommit({ "fs": zenfs, ...where, "oid": oid });
	const paths = (config.get("paths") as string[]).filter((path) => path !== "--").map((path) => inRepo(cwd, path) ?? path);
	const changes = await changesIn(where, oid);
	const head = headed({ "oid": oid, "message": commit.message, "author": commit.author });

	return changes === undefined
		? {
				...ok(head),
				"stderr": NOT_KNOWN
			}
		: ok(`${head}\n${await shownAs(config, changes.filter((change) => paths.length === 0 || paths.some((path) => under(change.path, path))))}`);
}

// A setting read, set or taken out, or all of them. (its exit codes are git's, which a script reads)
async function settings(config: Juvy, where: Where): Promise<Result> {
	const [name, value, ...rest] = config.get("setting") as string[];

	if (config.get("list") === true) {
		return ok((await settingsOf(where)).map((each) => `${each.name}=${each.value}\n`).join(""));
	}

	if (name === undefined || rest.length > 0 || (value !== undefined && (config.get("get") === true || config.get("unset") === true))) {
		return fail("usage: git config [--get | --unset] <name>, git config <name> <value>, or git config --list", 129);
	}

	if (!/^[\w-]+\.(?:.+\.)?[a-z][\da-z-]*$/iu.test(name)) {
		return fail(name.includes(".")
			? `error: invalid key: ${name}`
			: `error: key does not contain a section: ${name}`);
	}

	if (value !== undefined) {
		await setConfig({
			"fs": zenfs,
			...where,
			"path": name,
			"value": value
		});

		return ok("");
	}

	// (a section's name and a setting's are the same in any case, and what's between them isn't)
	const [section, ...within] = name.split(".");
	const known = [section.toLowerCase(), ...within.slice(0, -1), within.at(-1).toLowerCase()].join(".");
	const found = (await settingsOf(where)).findLast((each) => each.name === known);

	if (config.get("unset") === true) {
		if (found !== undefined) {
			await setConfig({
				"fs": zenfs,
				...where,
				"path": known,
				"value": undefined
			});
		}

		return { "stdout": "", "stderr": "", "exitCode": found === undefined ? 5 : 0 };
	}

	return found === undefined
		? { "stdout": "", "stderr": "", "exitCode": 1 }
		: ok(found.value + "\n");
}

async function diff(config: Juvy, cwd: string): Promise<Result> {
	const wantStaged = config.get("staged") === true || config.get("cached") === true;
	const paths = (config.get("paths") as string[]).map((path) => inRepo(cwd, path) ?? "\u0000");
	const { staged, unstaged } = await engine.status();
	const changes = (wantStaged
		? staged
		: unstaged.filter((change) => !(change.status === "A" && !staged.some((each) => each.path === change.path)))).filter((change) => paths.length === 0 || paths.some((path) => under(change.path, path)));

	return ok(await shownAs(config, changes.map(({ path }) => ({
		"path": path,
		"contents": async () => ({ "before": await engine.headContent(path), "after": await engine.workingContent(path) })
	}))));
}

async function log(config: Juvy, cwd: string): Promise<Result> {
	const count = config.get("maxCount") as string;

	if (count !== "" && !/^\d+$/u.test(count)) {
		return fail(`fatal: '${count}': not an integer`, 128);
	}

	const where = { "dir": ROOT };
	const [first, ...rest] = (config.get("from") as string[]).filter((each) => each !== "--");
	const from = first === undefined
		? undefined
		: await revParse(where, first).catch((): undefined => undefined);
	const paths = from === undefined && first !== undefined
		? [first, ...rest]
		: rest;

	if (paths.length > 1) {
		return fail("fatal: git log keeps to one path here", 128);
	}

	const entries = await engine.history(count === ""
		? undefined
		: Number(count), paths[0] === undefined
		? undefined
		: inRepo(cwd, paths[0]), from);

	if (entries.length === 0 && first !== undefined) {
		return fail(`fatal: ambiguous argument '${first}': unknown revision or path not in the working tree.`, 128);
	}

	if (entries.length === 0) {
		return fail("fatal: your current branch does not have any commits yet", 128);
	}

	const ends = (await engine.shallowEnds()).includes(entries.at(-1).oid)
		? "(the clone's history ends here: git fetch --deepen=<n> brings n commits more, --unshallow all of it)\n"
		: "";

	const oneline = config.get("oneline") === true;
	const said: string[] = [];

	for (const entry of entries) {
		const changes = config.get("stat") === true || config.get("nameOnly") === true
			? await changesIn(where, entry.oid) ?? []
			: [];
		const files = await shownAs(config, changes);

		said.push((oneline
			? `${entry.oid.slice(0, 7)} ${entry.message.split("\n")[0]}\n`
			: headed(entry) + (files === ""
				? ""
				: "\n")) + files);
	}

	return {
		...ok(said.join(oneline ? "" : "\n")),
		"stderr": ends
	};
}

async function changedUnder(paths: string[], cwd: string): Promise<string[] | Result> {
	const { unstaged } = await engine.status();
	const files: string[] = [];

	for (const path of paths) {
		const relative = inRepo(cwd, path);

		if (relative === undefined) {
			return fail(`fatal: ${path}: '${path}' is outside repository at '${ROOT}'`, 128);
		}

		const matched = unstaged.filter((change) => under(change.path, relative)).map((change) => change.path);

		if (matched.length === 0 && !zenfs.existsSync(`${ROOT}/${relative}`)) {
			return fail(`fatal: pathspec '${path}' did not match any files`, 128);
		}

		files.push(...matched);
	}

	return [
		...new Set(files)
	];
}

export function create({ hub }: CommandHost): Record<string, Handler> {
	const changed = (): void => {
		hub.publish("git.changed");
	};

	const switchTo = async (config: Juvy): Promise<Result> => {
		const name = config.get("name") as string;
		const create = config.get("create") === true;

		if (name === "") {
			return fail("fatal: missing branch name", 128);
		}

		if (!create && !(await engine.branches()).all.includes(name)) {
			if (await engine.githubRemote() === undefined) {
				return fail(`fatal: invalid reference: ${name} (git switch -c ${name} makes it; git restore <path> undoes a file's changes)`, 128);
			}

			await requestOnce(hub, "git.checkout", { "name": name }, { "timeoutMs": 300_000 });

			return { "stdout": "", "stderr": `branch '${name}' set up to track 'origin/${name}'.\nSwitched to a new branch '${name}'\n`, "exitCode": 0 };
		}

		await engine.switchBranch(name, create);
		changed();

		return { "stdout": "", "stderr": `Switched to ${create ? "a new " : ""}branch '${name}'\n`, "exitCode": 0 };
	};

	// (each run where -C says, with what -c sets taken or refused; outside the workspace's repository, only what works
	// anywhere)
	const guarded = (name: string, handler: Handler): Handler => async (config, ctx, leading = {}) => {
		const setting = (leading["config"] ?? []).find((each) => !SETTINGS.has(each));
		const here = {
			...ctx,
			"cwd": (leading["directory"] ?? []).reduce(resolvePosix, ctx.cwd)
		};

		if (setting !== undefined) {
			return fail(`fatal: -c ${setting} isn't here: this git takes core.autocrlf=false, which is how it already leaves line endings`, 129);
		}

		const elsewhere = !ANYWHERE.has(name) && inRepo(here.cwd, ".") === undefined;

		if (elsewhere && ELSEWHERE[name] === undefined) {
			return fail(`fatal: git ${name} works in the workspace's repository, at '${ROOT}', and not yet elsewhere`, 128);
		}

		try {
			return await (elsewhere
				? ELSEWHERE[name]
				: handler)(config, here, leading);
		} catch (error) {
			return fail(`fatal: ${error instanceof Error
				? error.message
				: String(error)}`, 128);
		}
	};

	return Object.fromEntries(Object.entries({
		"version": () => Promise.resolve(ok(`git version isomorphic-git ${version()}\n`)),
		"init": async (config, ctx) => {
			const folder = resolvePosix(ctx.cwd, config.get("directory") as string);
			const bare = config.get("bare") === true;
			const branch = config.get("initialBranch") as string;

			await init({
				"fs": zenfs,
				...bare
					? { "gitdir": folder, "bare": true }
					: { "dir": folder },
				...branch === ""
					? {}
					: { "defaultBranch": branch }
			});

			return ok(config.get("quiet") === true
				? ""
				: `Initialized empty Git repository in ${bare
					? folder
					: folder + "/.git"}/\n`);
		},

		"ls-files": async (_config, ctx) => lsFiles(ctx.cwd),
		// (stdin is a string, a byte a character, that just-bash types opaque)

		"http-backend": async (_config, ctx) => httpBackend(environment(ctx), toBytes(ctx.stdin as unknown as string)),
		"clone": async (config, ctx) => {
			const repository = config.get("repository") as string;

			if (repository.includes(":")) {
				return fail(`fatal: git clone here takes a repository at a path, not '${repository}': the top bar's GitHub button loads one from GitHub`, 128);
			}

			const path = resolvePosix(ctx.cwd, repository);
			const directory = config.get("directory") as string || path.split("/").at(-1).replace(/\.git$/u, "");

			await cloneFrom(path, resolvePosix(ctx.cwd, directory));

			return {
				"stdout": "",
				"stderr": config.get("quiet") === true
					? ""
					: `Cloning into '${directory}'...\n`,
				"exitCode": 0
			};
		},

		"rev-parse": async (config, ctx, leading) => ok((await revParse(await repositoryOf(ctx.cwd, leading["gitdir"]?.at(-1)), config.get("rev") as string)).slice(0, config.get("short") === true
			? 7
			: undefined) + "\n"),
		"show": async (config, ctx, leading) => show(config, await repositoryOf(ctx.cwd, leading["gitdir"]?.at(-1)), ctx.cwd),
		"config": async (config, ctx, leading) => {
			const said = await settings(config, await repositoryOf(ctx.cwd, leading["gitdir"]?.at(-1)));

			// (where origin is shows outside the terminal too)
			if (config.get("unset") === true || (config.get("setting") as string[]).length > 1) {
				changed();
			}

			return said;
		},
		"status": async (config) => status(config),
		"diff": async (config, ctx) => diff(config, ctx.cwd),
		"log": async (config, ctx) => log(config, ctx.cwd),
		"add": async (config, ctx) => {
			if (inRepo(ctx.cwd, ".") === undefined) {
				const dir = await findRoot({ "fs": zenfs, "filepath": ctx.cwd });

				for (const path of config.get("all") === true
					? [dir]
					: config.get("paths") as string[]) {
					await gitAdd({
						"fs": zenfs,
						"dir": dir,
						"filepath": resolvePosix(ctx.cwd, path) === dir
							? "."
							: resolvePosix(ctx.cwd, path).slice(dir.length + 1)
					});
				}

				return ok("");
			}

			const paths = config.get("all") === true
				? ["/workspace"]
				: config.get("paths") as string[];

			if (paths.length === 0) {
				return fail("Nothing specified, nothing added.\nhint: Maybe you wanted to say 'git add .'?");
			}

			const files = await changedUnder(paths, ctx.cwd);

			if (!Array.isArray(files)) {
				return files;
			}

			await engine.stagePaths(files);
			changed();

			return ok("");
		},
		"restore": async (config, ctx) => {
			const staged = config.get("staged") === true;
			const paths = config.get("paths") as string[];

			if (paths.length === 0) {
				return fail("fatal: you must specify path(s) to restore");
			}

			const { "staged": stagedChanges, unstaged } = await engine.status();

			for (const path of paths) {
				const relative = inRepo(ctx.cwd, path) ?? "\u0000";
				const files = (staged ? stagedChanges : unstaged).filter((change) => under(change.path, relative) && (staged || !(change.status === "A" && !stagedChanges.some((each) => each.path === change.path))));

				if (files.length === 0) {
					return fail(`error: pathspec '${path}' did not match any file(s) known to git`);
				}

				for (const file of files) {
					await (staged
						? engine.unstage(file.path)
						: engine.discardFile(file.path));
				}
			}

			changed();

			return ok("");
		},
		"commit": async (config) => {
			const message = config.get("message") as string;

			if (config.get("amend") === true) {
				return fail("git: --amend isn't here yet");
			}

			if (message === "") {
				return fail("git: commit needs a message here (-m \"…\") — there's no editor to write one in");
			}

			if (config.get("all") === true) {
				const { unstaged, staged } = await engine.status();

				await engine.stagePaths(unstaged.filter((change) => !(change.status === "A" && !staged.some((each) => each.path === change.path))).map((change) => change.path));
			}

			const { staged } = await engine.status();

			if (staged.length === 0) {
				return fail("nothing added to commit (use \"git add\" to stage, or git commit -a)");
			}

			const { oid } = await engine.commitIndex(message);

			changed();

			return ok(`[${(await engine.branches()).current ?? "HEAD"} ${oid.slice(0, 7)}] ${message.split("\n")[0]}\n ${staged.length} file${staged.length === 1
				? ""
				: "s"} changed\n`);
		},
		"branch": async (config) => {
			const name = config.get("name") as string;

			if (name !== "") {
				await engine.createBranch(name);
				changed();

				return ok("");
			}

			const { current, all } = await engine.branches();

			return ok(all.map((each) => `${each === current
				? "*"
				: " "} ${each}\n`).join("") + (config.get("all") === true
				? (await engine.remoteBranches()).map((each) => `  remotes/origin/${each}\n`).join("")
				: ""));
		},
		"switch": async (config) => switchTo(config),
		"checkout": async (config) => switchTo(config),
		"fetch": async (config) => {
			if (config.get("remote") !== "origin") {
				return fail(`fatal: '${config.get("remote") as string}' does not appear to be a git repository — this workspace has origin, where it was loaded from`, 128);
			}

			const deepen = config.get("deepen") as string;

			if (deepen !== "" && !/^[1-9]\d*$/u.test(deepen)) {
				return fail(`fatal: depth ${deepen} is not a positive number`, 128);
			}

			const branch = config.get("branch") as string;
			const fetched = await requestOnce(hub, "git.fetch", {
				...branch === ""
					? {}
					: { "ref": branch },
				...deepen === ""
					? {}
					: {
							"deepen": Number(deepen)
						},
				"unshallow": config.get("unshallow") === true
			}, { "timeoutMs": 300_000 }) as { "ref": string; "tip": string; "commits": number; "shallow": boolean; "behind": number; "url": string };

			return { "stdout": "",
"stderr": `From ${fetched.url}\n * branch            ${fetched.ref} -> origin/${fetched.ref} (${fetched.tip.slice(0, 7)})\n${String(fetched.commits)} commit${fetched.commits === 1
				? ""
				: "s"} from HEAD here${fetched.shallow ? ", where the clone's history ends" : ", all of its history"}\n${fetched.behind > 0
				? `Your branch is behind 'origin/${fetched.ref}' by ${String(fetched.behind)} commit${fetched.behind === 1
					? ""
					: "s"}: git pull brings them in.\n`
				: ""}`,
"exitCode": 0 };
		},
		"pull": async (config) => {
			if (config.get("remote") !== "origin") {
				return fail(`fatal: '${config.get("remote") as string}' does not appear to be a git repository — this workspace has origin, where it was loaded from`, 128);
			}

			const branch = config.get("branch") as string;
			const pulled = await requestOnce(hub, "git.pull", branch === ""
				? {}
				: { "ref": branch }, { "timeoutMs": 300_000 }) as engine.Pulled & { "url": string };
			const from = `From ${pulled.url}\n * branch            ${pulled.ref} -> origin/${pulled.ref}\n`;
			const files = (pulled.files ?? []).map((file) => ` ${file}\n`).join("");

			switch (pulled.outcome) {
				case "up to date":
				case "ahead":
					return { "stdout": "Already up to date.\n", "stderr": from, "exitCode": 0 };
				case "fast-forwarded":
					return { "stdout": `Updating ${pulled.from?.slice(0, 7) ?? ""}..${pulled.to?.slice(0, 7) ?? ""}\nFast-forward\n${files}`, "stderr": from, "exitCode": 0 };
				case "merged":
					return { "stdout": `Merge made: ${pulled.to?.slice(0, 7) ?? ""}\n${files}`, "stderr": from, "exitCode": 0 };
				case "merge conflicts":
					return { "stdout": `${(pulled.conflicts ?? []).map((file) => `CONFLICT (content): Merge conflict in ${file}\n`).join("")}Automatic merge failed; fix conflicts and then commit the result.\n`, "stderr": from, "exitCode": 1 };
				case "diverged":
					return fail(`${from}error: your local changes would be overwritten by merge.\nhint: commit them first: git commit -am <message>, then git pull.`);
				case "conflicts":
				default:
					return fail(`${from}error: your local changes to the following files would be overwritten by merge:\n${(pulled.conflicts ?? []).map((file) => `\t${file}\n`).join("")}Please commit your changes or restore them before you merge.\nAborting`);
			}
		},
		"merge": async (config) => {
			if (config.get("abort") !== true) {
				return fail("fatal: git merge isn't here but for --abort: git pull merges GitHub's branch into yours when each has moved on", 128);
			}

			if (await engine.mergingIn() === undefined) {
				return fail("fatal: There is no merge to abort (MERGE_HEAD missing).", 128);
			}

			await engine.abortMerge();
			changed();

			return ok("");
		},
		"push": async (config) => {
			if (config.get("remote") !== "origin") {
				return fail(`fatal: '${config.get("remote") as string}' does not appear to be a git repository — this workspace has origin, where it was loaded from`, 128);
			}

			const branch = config.get("branch") as string;
			const pushed = await requestOnce(hub, "git.push", {
				...branch === ""
					? {}
					: { "ref": branch },
				"force": config.get("force") === true
			}, { "timeoutMs": 300_000 }) as { "ref": string; "ok": boolean; "error"?: string; "url": string };

			return pushed.ok
				? { "stdout": "", "stderr": `To ${pushed.url}\n   ${pushed.ref} -> ${pushed.ref}\n`, "exitCode": 0 }
				: fail(`To ${pushed.url}\n ! [rejected]        ${pushed.ref} -> ${pushed.ref} (${pushed.error ?? "refused"})\nerror: failed to push some refs to '${pushed.url}'`);
		}
	} satisfies Record<string, Handler>).map(([name, handler]) => [
		name,
		guarded(name, handler)
	]));
}
