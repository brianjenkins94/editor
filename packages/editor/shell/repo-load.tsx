/** @jsxImportSource preact */
import type { StepSaid } from "../shared/startup";
import type { ShellContext, ShellFeature } from "./feature";
import type { RepoBinding } from "./github-auth";
import { instance } from "../shared/instance";
import { STARTUP } from "../shared/startup";
import { WORKSPACE_BYTES } from "../shared/workspace-bytes";
import { addressRepo, showRepo } from "./address";
import { createStore, errText, githubLog, shared, statusOf, useStore } from "./feature";
import { signInSettled } from "./sign-in";

const state = createStore<{ "input": string; "loading": boolean; "error"?: string; "behind"?: { "ref": string; "count": number }; "catching"?: boolean; "caught"?: string }>({ "input": "", "loading": false });

interface Pulled { "outcome": string; "files"?: string[]; "conflicts"?: string[] }

let shell: ShellContext | undefined;

function pickOpenEditors(paths: string[]): string[] {
	const preferred = paths.find((path) => /^readme\.md$/iu.test(path)) ?? paths.find((path) => /\.(?:tsx?|jsx?|html|md)$/iu.test(path)) ?? paths[0];

	return preferred !== undefined
		? ["/workspace/" + preferred]
		: [];
}

async function loadRepo(input = state.get().input): Promise<void> {
	const match = /^([^\s/]+)\/([^\s/]+)$/u.exec(input.trim());

	if (match === null) {
		state.set({ "error": "Use the form owner/repo" });

		return;
	}

	state.set({ "loading": true, "error": undefined });

	const span = githubLog.span("editor.shell.repo-load.githubLoadRepo", {
		"repo": input.trim()
	});

	try {
		const [, owner, repo] = match;
		const signedIn = await (await import("./session")).viaProxy();
		const { connectGitHub } = await import("./github");
		const gh = await connectGitHub();
		const meta = await gh.getRepo(owner, repo);

		if (meta === undefined) {
			state.set({
				"error": signedIn ? "Repo not found, or not one you've given the editor access to." : "Repo not found. A private one needs you signed in with GitHub."
			});
			span.error("repo not found or not visible");

			return;
		}

		let files: { "path": string; "bytes": Uint8Array }[];

		try {
			const { cloneRepo } = await import("./git-clone");

			({ files } = await cloneRepo(owner, repo));
			span.info("cloned", { "files": files.length });
		} catch (error) {
			span.warn("clone failed — reading through the API", {
				"error": errText(error)
			});
			files = await gh.readRepo(owner, repo);
		}

		if (files.length === 0) {
			state.set({ "error": "That repo has no files" });
			span.error("repo has no files", { "branch": meta.default_branch });

			return;
		}

		// (one that can't fit isn't loaded, so the workspace it would replace is kept)
		const bytes = files.reduce((total, file) => total + file.bytes.length, 0);

		if (bytes > WORKSPACE_BYTES) {
			state.set({ "error": `${owner}/${repo} is ${String(Math.ceil(bytes / 1048576))} MB with its history, more than the workspace's ${String(WORKSPACE_BYTES / 1048576)} MB holds.` });
			span.error("repo too big for the workspace", { "bytes": bytes });

			return;
		}

		const projectFiles = files.map((file) => ({ "path": "/workspace/" + file.path, "bytes": file.bytes }));

		shell?.hub.publish("project.openFiles", {
			"files": projectFiles,
			"openEditors": pickOpenEditors(files.map((file) => file.path).filter((path) => !path.startsWith(".git/")))
		});

		const binding = { "owner": owner, "repo": repo, "branch": meta.default_branch };

		shared.set({ "boundRepo": binding, "githubOpen": false });
		showRepo(binding);
		shell?.hub.publish("session.event", { "name": "repo.loaded", "detail": `${owner}/${repo}` });
		state.set({ "input": "" });
		span.info("loaded", { "branch": meta.default_branch, "files": files.length, "bytes": bytes });
	} catch (error) {
		state.set({
			"error": error instanceof Error
				? error.message
				: "Could not load the repo"
		});
		span.error("load failed", {
			"error": errText(error),
			"status": statusOf(error)
		});
	} finally {
		span.end();
		state.set({ "loading": false });
	}
}

// The workspace with no repository in it, and what was written there before one was. What isn't pushed of the one closed is
// kept, as it is when another is loaded.
function closeRepo(): void {
	shell?.hub.publish("project.openFiles", { "files": [], "openEditors": [] });
	shared.set({ "boundRepo": undefined, "githubOpen": false });
	showRepo(undefined);
	state.set({ "error": undefined, "behind": undefined, "caught": undefined });
}

// (the workbench says it's over once a repository's files are written: until then it's downloading, or being opened)
function startupSays(repository: StepSaid["state"], title?: string): void {
	shell?.hub.publish(STARTUP, { "step": "repository", "state": repository, "title": title } satisfies StepSaid);
}

async function fromAddress(rpc: ShellContext["rpc"]): Promise<void> {
	await signInSettled;

	const locks = typeof navigator === "undefined"
		? undefined
		: (navigator as Navigator & { "locks"?: LockManager }).locks;

	if (locks === undefined) {
		await fromAddressNow(rpc);

		return;
	}

	const ran = await locks.request(`editor.repo-load${instance === undefined
		? ""
		: `.${instance}`}`, { "ifAvailable": true }, async (lock) => {
		if (lock === null) {
			return false;
		}

		await fromAddressNow(rpc);

		return true;
	});

	if (!ran) {
		startupSays("exited");
	}

	if (!ran && addressRepo() !== undefined) {
		githubLog.info("another tab is loading into this workspace: this one waits for a reload");
		shared.set({ "githubOpen": true });
		state.set({ "error": "Another tab of the editor is loading a repository into this workspace. Reload this tab once it's done to see it here." });
	}
}

async function fromAddressNow(rpc: ShellContext["rpc"]): Promise<void> {
	const wanted = addressRepo();

	const asked = await rpc.request("git.origin", undefined, { "timeoutMs": 10_000, "waitForResponderMs": 120_000 }).then((origin) => ({ "origin": origin as RepoBinding | null }), (error: unknown) => ({
		"error": errText(error)
	}));

	if ("error" in asked) {
		githubLog.warn("the workspace's origin went unanswered: it's kept", asked);
		startupSays("exited");

		return;
	}

	const bound = asked.origin ?? undefined;

	shared.set({ "boundRepo": bound });

	if (wanted === undefined || `${bound?.owner}/${bound?.repo}`.toLowerCase() === `${wanted.owner}/${wanted.repo}`.toLowerCase()) {
		startupSays("exited");

		if (bound !== undefined) {
			await behindGitHub(rpc, bound);
		}

		return;
	}

	shared.set({ "githubOpen": true });

	if (bound !== undefined) {
		startupSays("exited");
		state.set({ "input": `${wanted.owner}/${wanted.repo}`, "error": `This workspace is ${bound.owner}/${bound.repo}. Load opens ${wanted.owner}/${wanted.repo} in its place. What of ${bound.owner}/${bound.repo} isn't pushed is kept in this browser, and comes back when it's loaded again.` });

		return;
	}

	startupSays("loading", `Loading ${wanted.owner}/${wanted.repo}`);
	await loadRepo(`${wanted.owner}/${wanted.repo}`);

	if (state.get().error !== undefined) {
		startupSays("failed");
	}
}

async function behindGitHub(rpc: ShellContext["rpc"], bound: RepoBinding): Promise<void> {
	await githubLog.span("editor.shell.repo-load.behind", { "repo": `${bound.owner}/${bound.repo}` }, async (span) => {
		const fetched = await rpc.request("git.fetch", {}, { "timeoutMs": 120_000 }).then((reply) => reply as { "ref": string; "behind": number }, (error: unknown) => {
			span.warn("couldn't fetch: no offer", {
				"error": errText(error)
			});

			return undefined;
		});

		span.end({ "behind": fetched?.behind ?? 0 });

		if (fetched !== undefined && fetched.behind > 0) {
			state.set({
				"behind": { "ref": fetched.ref, "count": fetched.behind },
				"caught": undefined
			});
			shared.set({ "githubOpen": true });
		}
	});
}

async function fastForward(): Promise<void> {
	state.set({ "catching": true, "error": undefined });

	await githubLog.span("editor.shell.repo-load.fastForward", {}, async (span) => {
		try {
			const pulled = await (shell?.rpc.request("git.pull", {}, { "timeoutMs": 300_000 }) as Promise<Pulled> | undefined);

			if (pulled === undefined) {
				return;
			}

			span.end({ "outcome": pulled.outcome, "count": pulled.files?.length ?? 0 });

			if (pulled.outcome === "conflicts") {
				state.set({ "error": `GitHub changed files you've changed here, so it can't catch up: ${(pulled.conflicts ?? []).join(", ")}` });
			} else if (pulled.outcome === "merge conflicts") {
				state.set({ "behind": undefined,
"error": `GitHub and this workspace changed the same lines of ${(pulled.conflicts ?? []).join(", ")}: both are marked in the file${pulled.conflicts?.length === 1
					? ""
					: "s"}. Settle them and commit.` });
			} else {
				state.set({ "behind": undefined,
"caught": `${pulled.outcome === "merged"
					? "Merged"
					: "Caught up with"} GitHub (${String(pulled.files?.length ?? 0)} files).` });
			}
		} catch (error) {
			state.set({
				"error": errText(error)
			});
			span.end({
				"error": errText(error)
			});
		} finally {
			state.set({ "catching": false });
		}
	});
}

export function LoadSection() {
	const { githubUser, boundRepo } = useStore(shared);
	const { input, loading, error, behind, catching, caught } = useStore(state);

	return (
		<>
			{behind !== undefined && (
				<>
					<span class="wa-caption-2xs">
						{`GitHub's ${behind.ref} has ${String(behind.count)} commit${behind.count === 1
							? ""
							: "s"} this workspace doesn't.`}
					</span>

					<div class="wa-cluster wa-gap-xs">
						<wa-button variant="brand" size="s" aria-label="Fast-forward" disabled={catching === true} onClick={() => { void fastForward(); }}>
							{catching === true
								? "Fast-forwarding…"
								: "Fast-forward"}
						</wa-button>
					</div>
				</>
			)}

			<status-line text={caught} />

			<span class="wa-heading-s">
				{githubUser === undefined
					? "Load a public repo"
					: "Load a repo"}
			</span>

			<span class="wa-caption-2xs">Its files open in the workspace.</span>

			<inline-form
				label="Repository to load"
				label-hidden
				placeholder="owner/repo"
				verbatim
				value={input}
				action="Load"
				busy={loading}
				problem={error}
				onInput={(event: Event) => { state.set({ "input": (event.currentTarget as HTMLElement & { "value": string }).value }); }}
				onsend={() => { void loadRepo(); }}
			/>

			{boundRepo !== undefined && (
				<wa-button size="s" appearance="outlined" disabled={loading} onClick={closeRepo}>
					{`Close ${boundRepo.owner}/${boundRepo.repo}`}
				</wa-button>
			)}
		</>
	);
}

export const repoLoad: ShellFeature = {
	"start": (given) => {
		shell = given;
		given.hub.subscribe("project.back", () => {
			const { boundRepo } = shared.get();

			if (boundRepo !== undefined) {
				void behindGitHub(given.rpc, boundRepo);
			}
		});
		void fromAddress(given.rpc);
	}
};
