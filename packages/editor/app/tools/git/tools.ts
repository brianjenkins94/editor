import type { ChangeProblems } from "../../../workbench/agent-tools/change-problems";
import type { ToolFamily, ToolHost } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { cut, cutFiles } from "../cut";
import { YIELD_MS } from "../host";

// (TypeScript loads the project the first time; a commit doesn't wait on it longer)
const COMPARING_MS = 120_000;

// The errors what's to be committed brings in: asked before it is, as nothing has changed since once it is. One that
// can't be asked doesn't stop the commit.
async function broken(request: ToolHost["request"], paths: string[] | undefined, signal: AbortSignal): Promise<{ "broke"?: ChangeProblems["made"]; "unchecked"?: string }> {
	try {
		const { made } = await request("code.made", undefined, signal, COMPARING_MS) as ChangeProblems;
		const errors = made.filter(({ severity, by }) => severity === "error" && (paths === undefined || by.some((path) => paths.includes(path))));

		return errors.length === 0
			? {}
			: { "broke": errors };
	} catch (error) {
		signal.throwIfAborted();

		return {
			"unchecked": error instanceof Error
				? error.message
				: String(error)
		};
	}
}

const git: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_log",
			"config": {
				"description": "The commits from HEAD back, newest first: every one, or only those that changed a file (its renames followed). Each with its oid, short oid, first line of its message, author and date. A shallow clone's history ends where it ends: `shallow` says so, and git_fetch's deepen brings more. Returns { commits: [{ oid, short, message, author, date }], shallow? }.",
				"inputSchema": {
					"path": z.string().optional().describe("Only the commits that changed this file (relative to the workspace)."),
					"limit": z.number().optional().describe("How many, at most (default 20, at most 500).")
				}
			},
			"handler": async ({ path, limit }, { signal }) => ok(request("git.log", { "path": path, "limit": limit }, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_show",
			"config": {
				"description": "A file as it was at a revision: a commit's oid (or its beginning), a branch, a tag, or HEAD. A branch or tag this clone hasn't (it's one commit deep) is fetched from the repository first — `full-editor` is the editor before the rewrite reduced it. Returns { path, rev, lines, content, truncated? }.",
				"inputSchema": {
					"path": z.string().describe("The file (relative to the workspace)."),
					"rev": z.string().describe("The commit (oid or its beginning), branch, tag or HEAD.")
				}
			},
			"handler": async ({ path, rev }, { signal }) => ok(request("git.show", { "path": path, "rev": rev }, signal))
		})
	},
	{
		"timeoutMs": 120000,
		"tool": defineTool({
			"name": "git_blame",
			"config": {
				"description": "Which commit last changed each line of a file, as runs of lines: each run's lines (1-based), the commit (`working` for an uncommitted change), its message's first line, author and date. A run marked boundary is as old as the oldest version this clone has, or older. Returns { path, runs: [{ from, to, commit, message?, author?, date?, boundary? }], versions, shallow? }.",
				"inputSchema": {
					"path": z.string().describe("The file (relative to the workspace)."),
					"from": z.number().optional().describe("The first line to say (1-based)."),
					"to": z.number().optional().describe("The last line to say.")
				}
			},
			"handler": async ({ path, from, to }, { signal }) => ok(request("git.blame", { "path": path, "from": from, "to": to }, signal))
		})
	},
	{
		"timeoutMs": 120000,
		"tool": defineTool({
			"name": "git_status",
			"config": {
				"description": "The workspace's changed files, each A, M or D, staged or not. Returns { files }.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("git.status", { "whole": true }, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_diff",
			"config": {
				"description": "A unified diff of the working tree against the last commit: one file's, or every changed file's. Returns { diff }, past 30,000 characters its middle left out.",
				"inputSchema": {
					"path": z.string().optional().describe("Only this file's (relative to the workspace).")
				}
			},
			"handler": async ({ path }, { signal }) => {
				const { diff } = await request("git.diff", { "path": path }, signal) as { "diff": string };

				return ok({
					"diff": cut(diff, "ask for one file's (path), or git_review's hunks")
				});
			}
		})
	},
	{
		"timeoutMs": 600000,
		"tool": defineTool({
			"name": "git_review",
			"config": {
				"description": "The working tree's changes as hunks, each with an id that git_commit and git_discard take: per file its status and hunks (the HEAD and working lines each replaces, removed and added). Returns { files: [{ path, status, hunks: [{ id, head, working, removed, added }] }], head }.",
				"inputSchema": {
					"paths": z.array(z.string()).optional().describe("Only these files (relative to the workspace); default, every change.")
				}
			},
			"handler": async ({ paths }, { signal }) => ok(request("git.review", { "paths": paths }, signal))
		})
	},
	{
		"timeoutMs": 600000,
		"tool": defineTool({
			"name": "git_commit",
			"config": {
				"description": "Commit every change, or the files given — each whole, or only some of its hunks (ids from git_review) — with a message. The working tree keeps what isn't committed. Returns { oid, broke?, unchecked? }: broke is the errors TypeScript and ESLint find that weren't there before the change, in the files committed and those importing them, as code_made gives them: they're this change's, so fix them. unchecked is why that couldn't be asked. The first commit in a page waits while the project loads.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"message": z.string().describe("The commit message."),
					"files": z.array(z.union([
						z.string(),
						z.object({
							"path": z.string(),
							"hunks": z.array(z.string()).optional()
						})
					])).optional().describe("Only these files (relative to the workspace), a path for the whole file's change or { path, hunks } for some of it; default, every change.")
				}
			},
			"handler": async ({ message, files }, { signal }) => {
				const chosen = Array.isArray(files)
					? files.map((file) => (typeof file === "string"
							? { "path": file }
							: file))
					: undefined;
				const found = await broken(request, chosen?.map(({ path }) => path), signal);

				return ok({
					...await request("git.commit", {
						"message": message,
						...chosen === undefined
							? {}
							: { "files": chosen }
					}, signal) as { "oid": string },
					...found
				});
			}
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_discard",
			"config": {
				"description": "Throw away a file's uncommitted change, back to HEAD (an added file is deleted): all of it, or only the hunks given (ids from git_review). Can't be undone. Returns { ok }.",
				"inputSchema": {
					"path": z.string().describe("The file (relative to the workspace)."),
					"hunks": z.array(z.string()).optional().describe("Only these hunks; default, the whole change.")
				}
			},
			"handler": async ({ path, hunks }, { signal }) => ok(request("git.discard", {
				"path": path,
				...Array.isArray(hunks)
					? { "hunks": hunks }
					: {}
			}, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_branch",
			"config": {
				"description": "The branches and which one HEAD is on; with a name, one made at HEAD first (without switching to it). Returns { current, all }.",
				"inputSchema": {
					"name": z.string().optional().describe("A branch to make.")
				}
			},
			"handler": async ({ name }, { signal }) => ok(request("git.branch", { "name": name }, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "git_checkout",
			"config": {
				"description": "Switch to a branch; with create, make it at HEAD first, keeping the working tree's changes (git switch -c). A branch the clone hasn't fetched (it's one commit deep, its own branch only) is fetched from the GitHub repository first and made from origin's, as git switch does. Returns { current, all }.",
				"inputSchema": {
					"name": z.string().describe("The branch."),
					"create": z.boolean().optional().describe("Make it first.")
				}
			},
			"handler": async ({ name, create }, { signal }) => ok(request("git.checkout", { "name": name, "create": create === true }, signal))
		})
	},
	{
		"timeoutMs": 300000,
		"tool": defineTool({
			"name": "git_pull",
			"config": {
				"description": "Bring a branch (the current one, by default) up to the GitHub repository's (the terminal's git pull), through the editor's sign-in: the commits GitHub has that the workspace hasn't, their files written, the working tree's own changes kept — a fast-forward, or when each has moved on a merge commit of both (\"merged\"). \"merge conflicts\": both changed the same lines of the files listed, written with both sides marked; settle them and git_commit, and that commit is the merge (the terminal's git merge --abort gives it up). Nothing is touched when it can't: \"diverged\" (each has moved on and tracked files have changes here: commit them, then pull) or \"conflicts\" (GitHub changed files changed here, listed). Returns { ref, outcome: \"up to date\" | \"ahead\" | \"fast-forwarded\" | \"merged\" | \"merge conflicts\" | \"diverged\" | \"conflicts\", from?, to?, files? (the first 50; changed then says how many), conflicts?, url }.",
				"inputSchema": {
					"ref": z.string().optional().describe("The branch; default, the current one.")
				}
			},
			"handler": async ({ ref }, { signal }) => ok(cutFiles(await request("git.pull", { "ref": ref }, signal) as { "files"?: string[] }))
		})
	},
	{
		"timeoutMs": 300000,
		"tool": defineTool({
			"name": "git_fetch",
			"config": {
				"description": "What the GitHub repository has that the workspace hasn't, into origin/<branch>, the branch itself left where it is (the terminal's git fetch), through the editor's sign-in. With deepen, that many commits further back than the history ends — a loaded repository is one commit deep, so git_log sees nothing older until then (--deepen); with unshallow, all of it. Returns { ref, tip, commits (HEAD's history here now), shallow (whether it still ends short), url }.",
				"inputSchema": {
					"ref": z.string().optional().describe("The branch; default, the current one."),
					"deepen": z.number().int().positive().optional().describe("That many commits more of the history."),
					"unshallow": z.boolean().optional().describe("All of the history.")
				}
			},
			"handler": async ({ ref, deepen, unshallow }, { signal }) => ok(request("git.fetch", { "ref": ref, "deepen": deepen, "unshallow": unshallow === true }, signal))
		})
	},
	{
		"timeoutMs": 300000,
		"tool": defineTool({
			"name": "git_push",
			"config": {
				"description": "Push a branch (the current one, by default) to the GitHub repository the workspace was loaded from, as the same branch — through the editor's sign-in, so the page must be signed in with GitHub. A rejected update (not a fast-forward, a protected branch) comes back as ok: false. Returns { ref, ok, error?, url }.",
				"inputSchema": {
					"ref": z.string().optional().describe("The branch; default, the current one."),
					"force": z.boolean().optional().describe("Even when it isn't a fast-forward.")
				}
			},
			"handler": async ({ ref, force }, { signal }) => ok(request("git.push", { "ref": ref, "force": force === true }, signal))
		})
	}
];

export default git;
