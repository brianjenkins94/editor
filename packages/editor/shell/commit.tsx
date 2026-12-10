/** @jsxImportSource preact */
import type { ComponentChildren } from "preact";
import type { ShellContext, ShellFeature } from "./feature";
import { isEntry } from "@brianjenkins94/util/env";
import { GitCommit } from "lucide";
import { useState } from "preact/hooks";
import { ghError, ghOk, popoverBody } from "theme/styles/shell";
import { errText, githubLog, shared, statusOf, useStore } from "./feature";
import { Icon } from "./icon";

export interface CommitOutcome { "said": string; "failed": boolean; "made"?: string }

interface Pulled { "ref": string; "outcome": string; "files"?: string[]; "conflicts"?: string[] }

export interface PickedFile { "path": string; "except"?: number[] }

export async function commitOnly(rpc: Pick<ShellContext["rpc"], "request">, message: string, files: PickedFile[], why: string): Promise<CommitOutcome> {
	return githubLog.span("editor.shell.commit.commitOnly", { "count": files.length }, async (span) => {
		try {
			const committed = await rpc.request("git.commit", { "message": message, "files": files }, { "timeoutMs": 600_000 }) as { "oid": string };
			const made = committed.oid.slice(0, 7);

			return {
				"said": `Committed ${made}, not pushed: ${why}`,
				"failed": false,
				"made": made
			};
		} catch (failure) {
			span.error("commit failed", {
				"error": errText(failure)
			});

			return {
				"said": failure instanceof Error
					? failure.message
					: "Commit failed",
				"failed": true
			};
		}
	});
}

// Why GitHub's changes can't come in: the files left out of the commit, still changed here.
async function heldBack(rpc: Pick<ShellContext["rpc"], "request">): Promise<string> {
	const { "files": left } = await rpc.request("git.status", undefined, { "timeoutMs": 120_000 }) as { "files": { "path": string }[] };
	const one = left.length === 1;

	return `GitHub has commits this workspace doesn't, and it can't take them in while ${left.map(({ path }) => path).join(", ")} ${one
		? "has"
		: "have"} changes that aren't committed. Commit or undo ${one
		? "it"
		: "them"}, and the next commit takes GitHub's in and pushes`;
}

export async function commitAndPush(rpc: Pick<ShellContext["rpc"], "request">, message: string, repo: string, files?: PickedFile[]): Promise<CommitOutcome> {
	const span = githubLog.span("editor.shell.commit.githubCommit", {
		"repo": repo,
		...files === undefined
			? {}
			: { "count": files.length }
	});
	let made: string | undefined;
	const commit = async (): Promise<string> => {
		const committed = await rpc.request("git.commit", {
			"message": message,
			...files === undefined
				? {}
				: { "files": files }
		}, { "timeoutMs": 600_000 }) as { "oid": string };

		return committed.oid.slice(0, 7);
	};

	try {
		const pull = async (): Promise<Pulled> => rpc.request("git.pull", {}, { "timeoutMs": 300_000 }) as Promise<Pulled>;
		let pulled = await pull();

		if (pulled.outcome === "conflicts") {
			throw new Error(`GitHub changed files you've changed here, so it can't catch up: ${(pulled.conflicts ?? []).join(", ")}`);
		}

		if (pulled.outcome === "diverged" && files?.length !== 0) {
			made = await commit();
			pulled = await pull();
		}

		// (what's left out of a commit holds GitHub's changes back, and a push before them is refused)
		if (pulled.outcome === "diverged") {
			throw new Error(await heldBack(rpc));
		}

		if (pulled.outcome === "merge conflicts") {
			throw new Error(`GitHub and this workspace changed the same lines of ${(pulled.conflicts ?? []).join(", ")}: both are marked in the file${pulled.conflicts?.length === 1
				? ""
				: "s"}. Settle them and commit again, and that commit is the merge`);
		}

		const caught = pulled.outcome === "fast-forwarded" || pulled.outcome === "merged"
			? `${pulled.outcome === "merged"
				? "Merged"
				: "Caught up with"} GitHub (${String(pulled.files?.length ?? 0)} files). `
			: "";
		const { "files": status } = await rpc.request("git.status", undefined, { "timeoutMs": 120_000 }) as { "files": { "path": string; "offered"?: false }[] };
		const changed = status.filter(({ path, offered }) => offered !== false && path !== ".silo/.gitignore" && path !== ".silo/.gitattributes");

		if ((files === undefined
			? changed.length > 0
			: files.length > 0) && made === undefined) {
			made = await commit();
		}

		const pushed = await rpc.request("git.push", {}, { "timeoutMs": 300_000 }) as { "ref": string; "ok": boolean; "error"?: string };

		if (!pushed.ok) {
			throw new Error(`GitHub refused the push to ${pushed.ref}${pushed.error === undefined
				? ""
				: `: ${pushed.error}`}`);
		}

		span.info("committed and pushed", {
			"files": changed.length,
			"ref": pushed.ref,
			"pulled": pulled.outcome,
			...made === undefined
				? {}
				: { "sha": made }
		});

		// (a commit made, none asked for, as Push asks, or none needed)
		let said = `Nothing to commit: pushed ${pushed.ref}`;

		if (made !== undefined) {
			said = `Committed ${made} and pushed ${pushed.ref}`;
		} else if (files?.length === 0) {
			said = `Pushed ${pushed.ref}`;
		}

		return {
			"said": caught + said,
			"failed": false,
			...made === undefined
				? {}
				: { "made": made }
		};
	} catch (failure) {
		const text = failure instanceof Error
			? failure.message
			: "Commit failed";

		span.error("commit or push failed", {
			"error": errText(failure),
			"status": statusOf(failure),
			...made === undefined
				? {}
				: { "sha": made }
		});

		return {
			"said": made === undefined
				? text
				: `Committed ${made}, but not pushed: ${text}`,
			"failed": true,
			...made === undefined
				? {}
				: { "made": made }
		};
	} finally {
		span.end();
	}
}

// What waits to be pushed, pushed, as Push does (D-34): GitHub's commits taken in first, and nothing committed.
export async function pushWaiting(rpc: Pick<ShellContext["rpc"], "request">, repo: string): Promise<CommitOutcome> {
	return commitAndPush(rpc, "", repo, []);
}

function CommitControl({ shell }: { "shell": ShellContext }) {
	const { githubUser, boundRepo } = useStore(shared);
	const [open, setOpen] = useState(false);
	const [message, setMessage] = useState("");
	const [committing, setCommitting] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [result, setResult] = useState<string | undefined>(undefined);
	const [branch, setBranch] = useState<string | undefined>(undefined);

	const commit = async (): Promise<void> => {
		const said = message.trim();

		if (boundRepo === undefined) {
			setError("Load a repo first");

			return;
		}

		if (said === "") {
			setError("Enter a commit message");

			return;
		}

		setCommitting(true);
		setError(undefined);
		setResult(undefined);

		const done = await commitAndPush(shell.rpc, said, boundRepo.owner + "/" + boundRepo.repo);

		if (done.made !== undefined) {
			setMessage("");
		}

		if (done.failed) {
			setError(done.said);
		} else {
			setResult(done.said);
		}

		setCommitting(false);
	};

	const body = (): ComponentChildren => {
		if (githubUser === undefined) {
			return <span class="wa-caption-2xs">Sign in with GitHub first.</span>;
		}

		if (boundRepo === undefined) {
			return <span class="wa-caption-2xs">Load a repo first — a commit is pushed to the repo the workspace came from.</span>;
		}

		return (
			<>
				<span class="wa-caption-2xs">
					To
					{" "}

					<strong>
						{boundRepo.owner}
						/

						{boundRepo.repo}
					</strong>

					{" "}
					on

					{" "}

					<strong>{branch ?? boundRepo.branch}</strong>
				</span>

				<wa-input
					size="small"
					placeholder="Commit message"
					value={message}
					aria-label="Commit message"
					onInput={(event: Event) => { setMessage((event.currentTarget as HTMLInputElement).value); }}
					onKeyDown={(event: KeyboardEvent) => {
						if (event.key === "Enter") {
							event.preventDefault();
							void commit();
						}
					}}
				/>

				{error !== undefined && <span class={"wa-caption-2xs " + ghError()}>{error}</span>}

				{result !== undefined && (
					<span class={"wa-caption-2xs " + ghOk()}>
						{result}
					</span>
				)}

				<div class="wa-cluster wa-gap-xs">
					<wa-button variant="brand" size="small" disabled={committing || message.trim() === ""} onClick={() => { void commit(); }}>{committing ? "Committing…" : "Commit and push"}</wa-button>
				</div>
			</>
		);
	};

	return (
		<>
			<wa-button
				id="shell-commit"
				appearance="plain"
				size="small"
				title={boundRepo !== undefined
					? "Commit and push to " + boundRepo.owner + "/" + boundRepo.repo
					: "Commit and push"}
				aria-label="Commit"
			>
				<Icon node={GitCommit} />
			</wa-button>

			<wa-popover
				for="shell-commit"
				placement="bottom-start"
				open={open}
				onwa-show={(event: Event) => {
					if (event.target === event.currentTarget) {
						setError(undefined);
						setResult(undefined);
						setOpen(true);
						void shell.rpc.request("git.branch", undefined, { "timeoutMs": 10_000 }).then((branches) => {
							setBranch((branches as { "current"?: string }).current);
						}, () => {
							setBranch(undefined);
						});
					}
				}}
				onwa-hide={(event: Event) => {
					if (event.target === event.currentTarget) {
						setOpen(false);
					}
				}}
			>
				<div class={"wa-stack wa-gap-xs " + popoverBody()} role="group" aria-label="Commit to GitHub">
					<span class="wa-font-weight-semibold wa-font-size-s">Commit and push</span>

					{body()}
				</div>
			</wa-popover>
		</>
	);
}

export const commit: ShellFeature = {
	"control": { "place": "start", "Control": CommitControl }
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// The workbench's git over the hub, stood in: each request answered as `answers` says, a value or a function of its arguments.
	const workbench = (answers: Record<string, unknown>) => {
		const asked: string[] = [];
		const rpc = {
			"request": async (subject: string, args: unknown) => {
				asked.push(subject);

				const answer = answers[subject];

				if (answer === undefined) {
					return Promise.reject(new Error(`Nothing answers ${subject}.`));
				}

				return Promise.resolve().then(() => (typeof answer === "function"
					? (answer as (args: unknown) => unknown)(args)
					: answer));
			}
		} as Pick<ShellContext["rpc"], "request">;

		return { "asked": asked, "rpc": rpc };
	};

	const upToDate = { "ref": "main", "outcome": "up to date" };
	const pushed = { "ref": "main", "ok": true };

	// what's picked is what's committed, and the commit's id is said
	const picked = [
		{ "path": "a.txt" },
		{
			"path": "b.txt",
			"except": [3]
		}
	];
	let given: unknown;
	const commitOf = ({ files }: { "files": unknown }) => {
		given = files;

		return { "oid": "abcdef0123" };
	};

	const committed = workbench({
		"git.pull": upToDate,
		"git.status": {
			"files": [
				{ "path": "a.txt" },
				{ "path": "b.txt" },
				{ "path": "c.txt" }
			]
		},
		"git.commit": commitOf,
		"git.push": pushed
	});

	assert.deepEqual(await commitAndPush(committed.rpc, "m", "someone/repo", picked), { "said": "Committed abcdef0 and pushed main", "failed": false, "made": "abcdef0" });
	assert.deepEqual(given, picked);

	// nothing changed: nothing committed, and it says so
	const nothing = workbench({
		"git.pull": { "ref": "main", "outcome": "ahead" },
		"git.status": { "files": [] },
		"git.push": pushed
	});

	assert.deepEqual(await commitAndPush(nothing.rpc, "m", "someone/repo"), { "said": "Nothing to commit: pushed main", "failed": false });
	assert.equal(nothing.asked.includes("git.commit"), false);

	// what waits is pushed, after GitHub's commits are taken in, and nothing's committed, though files are changed
	const waits = workbench({
		"git.pull": {
			"ref": "main",
			"outcome": "fast-forwarded",
			"files": ["c.txt"]
		},
		"git.status": {
			"files": [
				{ "path": "a.txt" }
			]
		},
		"git.push": pushed
	});

	assert.deepEqual(await pushWaiting(waits.rpc, "someone/repo"), { "said": "Caught up with GitHub (1 files). Pushed main", "failed": false });
	assert.equal(waits.asked.includes("git.commit"), false);

	// with nothing to push to, committed only, and why it wasn't pushed
	assert.deepEqual(await commitOnly(workbench({
		"git.commit": { "oid": "abcdef0123" }
	}).rpc, "m", [
		{ "path": "a.txt" }
	], "sign in with GitHub to push it"), { "said": "Committed abcdef0, not pushed: sign in with GitHub to push it", "failed": false, "made": "abcdef0" });

	// when GitHub changed a file changed here, nothing is committed, and it says which
	const behind = workbench({
		"git.pull": {
			"ref": "main",
			"outcome": "conflicts",
			"conflicts": ["a.txt", "b.txt"]
		}
	});

	assert.equal((await commitAndPush(behind.rpc, "m", "someone/repo")).said, "GitHub changed files you've changed here, so it can't catch up: a.txt, b.txt");
	assert.equal(behind.asked.includes("git.commit"), false);

	// a merge with conflicts: committed here, not pushed, and which files to settle
	const pulls = [
		{ "ref": "main", "outcome": "diverged" },
		{
			"ref": "main",
			"outcome": "merge conflicts",
			"conflicts": ["a.txt"]
		}
	];
	const nextPull = () => pulls.shift();
	const merging = workbench({
		"git.pull": nextPull,
		"git.commit": { "oid": "abcdef0123" }
	});
	const unmerged = await commitAndPush(merging.rpc, "m", "someone/repo");

	assert.equal(unmerged.failed, true);
	assert.match(unmerged.said, /^Committed abcdef0, but not pushed: GitHub and this workspace changed the same lines of a\.txt/u);
	assert.equal(merging.asked.includes("git.push"), false);

	// a file left out of the commit holds GitHub's changes back: committed here, not pushed, and which file
	const leftOut = workbench({
		"git.pull": { "ref": "main", "outcome": "diverged" },
		"git.status": {
			"files": [
				{ "path": "c.txt" }
			]
		},
		"git.commit": { "oid": "abcdef0123" }
	});
	const held = await commitAndPush(leftOut.rpc, "m", "someone/repo", [
		{ "path": "a.txt" }
	]);

	assert.equal(held.failed, true);
	assert.match(held.said, /^Committed abcdef0, but not pushed: .*c\.txt has changes that aren't committed/u);
	assert.equal(leftOut.asked.includes("git.push"), false);

	// a push refused after the commit: the commit's kept and said, with why
	const signedOut = () => {
		throw new Error("pushing needs you signed in with GitHub");
	};

	const refused = workbench({
		"git.pull": upToDate,
		"git.status": {
			"files": [
				{ "path": "a.txt" }
			]
		},
		"git.commit": { "oid": "feedface00" },
		"git.push": { "ref": "main", "ok": false, "error": "protected branch" }
	});
	const failed = workbench({
		"git.pull": upToDate,
		"git.status": {
			"files": [
				{ "path": "a.txt" }
			]
		},
		"git.commit": { "oid": "feedface00" },
		"git.push": signedOut
	});

	assert.deepEqual(await commitAndPush(refused.rpc, "m", "someone/repo"), { "said": "Committed feedfac, but not pushed: GitHub refused the push to main: protected branch", "failed": true, "made": "feedfac" });
	assert.equal((await commitAndPush(failed.rpc, "m", "someone/repo")).said, "Committed feedfac, but not pushed: pushing needs you signed in with GitHub");
}
