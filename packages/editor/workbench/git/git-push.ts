import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { HttpClient } from "isomorphic-git";
import type { RemoteResponse } from "../../shared/git-remote";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { remoteHttp } from "../../shared/git-remote";
import * as engine from "./git-engine";

export function installGitPush(hub: Hub, log: Logger): HttpClient {
	const shell = createRpcClient(hub);

	serve(hub, "git.branch", async (args) => {
		const name = (args as { "name"?: unknown } | null)?.name;

		if (typeof name === "string" && name !== "") {
			await engine.createBranch(name);
		}

		return engine.branches();
	});
	const remote = remoteHttp(async (request) => await shell.request("git.remote", request, { "timeoutMs": 300_000 }) as RemoteResponse);
	const said = (error: unknown): never => {
		const body = (error as { "data"?: { "response"?: unknown } } | null)?.data?.response;

		throw typeof body === "string" && body.trim() !== ""
			? new Error(`${(error as Error).message}: ${body.trim().slice(0, 300)}`)
			: error;
	};

	serve(hub, "git.checkout", async (args) => {
		const { name, create } = (args ?? {}) as { "name"?: unknown; "create"?: unknown };

		if (typeof name !== "string" || name === "") {
			throw new TypeError("git.checkout needs a branch name.");
		}

		if (create !== true && !(await engine.branches()).all.includes(name)) {
			const url = await engine.githubRemote();

			if (url === undefined || !await engine.fetchRef(remote, url, name).catch(said)) {
				throw new Error(`${name} isn't a branch here${url === undefined
					? ""
					: " or on GitHub"} (git switch -c ${name} makes it)`);
			}
		}

		await engine.switchBranch(name, create === true);
		hub.publish("git.changed");

		return engine.branches();
	});

	serve(hub, "git.pull", async (args) => {
		const { ref } = (args ?? {}) as { "ref"?: unknown };
		const url = await engine.githubRemote();

		if (url === undefined) {
			throw new Error("this workspace wasn't loaded from a GitHub repository, so there's nothing to bring it up to");
		}

		const pulled = await engine.pull(remote, url, typeof ref === "string" && ref !== ""
			? ref
			: undefined).catch(said);

		if (pulled.outcome === "fast-forwarded" || pulled.outcome === "merged" || pulled.outcome === "merge conflicts") {
			hub.publish("git.changed");
		}

		log.info("git pull", { "ref": pulled.ref, "outcome": pulled.outcome, "files": pulled.files?.length });

		return { ...pulled, "url": url };
	});

	serve(hub, "git.fetch", async (args) => {
		const { ref, deepen, unshallow } = (args ?? {}) as { "ref"?: unknown; "deepen"?: unknown; "unshallow"?: unknown };
		const url = await engine.githubRemote();

		if (url === undefined) {
			throw new Error("this workspace wasn't loaded from a GitHub repository, so there's nothing to fetch from");
		}

		if (deepen !== undefined && !(Number.isInteger(deepen) && (deepen as number) > 0)) {
			throw new TypeError("git.fetch's deepen is a number of commits, more than none");
		}

		const fetched = await engine.fetchBranch(remote, url, typeof ref === "string" && ref !== ""
			? ref
			: undefined, unshallow === true
			? Infinity
			: deepen as number | undefined).catch(said);

		hub.publish("git.changed");
		log.info("git fetch", {
			"ref": fetched.ref,
			"commits": fetched.commits,
			"shallow": fetched.shallow,
			"behind": fetched.behind
		});

		return { ...fetched, "url": url };
	});

	serve(hub, "git.waiting", async () => engine.waiting());

	serve(hub, "git.push", async (args) => {
		const { ref, force } = (args ?? {}) as { "ref"?: unknown; "force"?: unknown };
		const url = await engine.githubRemote();

		if (url === undefined) {
			throw new Error("this workspace wasn't loaded from a GitHub repository, so there's nowhere to push it");
		}

		const pushed = await engine.push(remote, url, typeof ref === "string" && ref !== ""
			? ref
			: undefined, force === true).catch(said);

		log.info("git push", { "ref": pushed.ref, "ok": pushed.ok });

		return { ...pushed, "url": url };
	});

	return remote;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { execFileSync, spawn } = await import("node:child_process");
	const path = await import("node:path");
	const { createHub } = await import("@brianjenkins94/hub");
	const disk = await import("@brianjenkins94/util/fs");
	const { log } = await import("@brianjenkins94/util/logger");
	const { fs } = await import("@zenfs/core");
	const { setConfig } = await import("isomorphic-git");

	const DIR = "/workspace";
	const ORIGIN = "https://github.com/someone/repo.git";
	const root = await disk.mkdtemp(path.join(disk.tmpdir(), "git-push-"));
	const bare = path.join(root, "repo.git");
	const clone = path.join(root, "clone");
	const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
		"encoding": "utf8",
		"env": {
			...process.env,
			"GIT_AUTHOR_NAME": "them",
			"GIT_AUTHOR_EMAIL": "them@localhost",
			"GIT_COMMITTER_NAME": "them",
			"GIT_COMMITTER_EMAIL": "them@localhost"
		}
	}).trim();

	// One of a remote's requests answered as GitHub would: `git http-backend` over the bare repository.
	const backend = async ({ url, method, headers, body }: { "url": string; "method": string; "headers": Record<string, string>; "body"?: Uint8Array }): Promise<RemoteResponse> => {
		const { pathname, search } = new URL(url);
		const child = spawn("git", ["http-backend"], {
			"env": {
				...process.env,
				"GIT_PROJECT_ROOT": root,
				"GIT_HTTP_EXPORT_ALL": "1",
				"PATH_INFO": pathname.replace(/^\/someone/u, ""),
				"QUERY_STRING": search.slice(1),
				"REQUEST_METHOD": method,
				"CONTENT_TYPE": Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "",
				"REMOTE_USER": "someone"
			}
		});
		const chunks: Uint8Array[] = [];

		child.stdout.on("data", (chunk: Uint8Array) => chunks.push(chunk));
		child.stdin.end(body === undefined
			? undefined
			: Buffer.from(body));
		await new Promise((resolve) => {
			child.on("close", resolve);
		});

		const output = Buffer.concat(chunks);
		const split = output.indexOf("\r\n\r\n");
		const head = output.subarray(0, split).toString().split("\r\n").map((line) => line.split(/:\s*/u));

		return {
			"status": Number(head.find(([name]) => name === "Status")?.[1].split(" ")[0] ?? 200),
			"statusText": "",
			"headers": Object.fromEntries(head.filter(([name]) => name !== "Status").map(([name, value]) => [
				name.toLowerCase(),
				value
			])),
			"body": new Uint8Array(output.subarray(split + 4))
		};
	};

	// The workbench's serves on a hub, the shell's `git.remote` sending each request on (or refusing a push, as told).
	const editor = ({ refuse }: { "refuse"?: string } = {}) => {
		const hub = createHub({ "id": "workbench" });
		const sent: string[] = [];

		serve(hub, "git.remote", async (args) => {
			const request = args as { "url": string; "method": string; "headers": Record<string, string>; "body"?: Uint8Array };

			sent.push(request.url);

			if (refuse !== undefined && request.url.endsWith("git-receive-pack")) {
				return {
					"status": 403,
					"statusText": "Forbidden",
					"headers": { "content-type": "text/plain" },
					"body": new TextEncoder().encode(refuse)
				};
			}

			return backend(request);
		});
		installGitPush(hub, log);

		const rpc = createRpcClient(hub);

		return {
			"sent": sent,
			"request": async (subject: string, args: unknown = {}) => rpc.request(subject, args, { "timeoutMs": 30_000 }) as Promise<Record<string, unknown>>
		};
	};

	const read = async (file: string) => fs.promises.readFile(`${DIR}/${file}`, "utf8");

	// A workspace as a clone leaves it, one commit in, and the repository on GitHub empty; `theirs` a commit there.
	const fresh = async () => {
		await disk.rm(bare, { "recursive": true, "force": true });
		await disk.rm(clone, { "recursive": true, "force": true });
		git("init", "--quiet", "--bare", "--initial-branch=main", bare);
		await fs.promises.rm(DIR, { "recursive": true, "force": true });
		await fs.promises.mkdir(DIR, { "recursive": true });
		engine.setAuthor(async () => Promise.resolve({ "name": "test", "email": "test@localhost" }));
		await engine.ensureRepo();
		await setConfig({
			"fs": fs,
			"dir": DIR,
			"path": "remote.origin.url",
			"value": ORIGIN
		});
		await setConfig({
			"fs": fs,
			"dir": DIR,
			"path": "remote.origin.fetch",
			"value": "+refs/heads/*:refs/remotes/origin/*"
		});
		await fs.promises.writeFile(`${DIR}/a.txt`, "one\n");
		await engine.commitAll("first");
	};

	const theirs = async (files: Record<string, string>) => {
		if (disk.existsSync(clone)) {
			git("-C", clone, "pull", "--quiet", "--ff-only");
		} else {
			git("clone", "--quiet", bare, clone);
		}

		for (const [file, text] of Object.entries(files)) {
			await disk.writeFile(path.join(clone, file), text);
		}

		git("-C", clone, "add", ".");
		git("-C", clone, "commit", "--quiet", "-m", "theirs");
		git("-C", clone, "push", "--quiet", "origin", "main");
	};

	try {
		// a push goes to the repository it was cloned from, each request through the shell
		await fresh();

		const first = editor();

		// (what waits to be pushed isn't known until GitHub's branch has been seen, D-34)
		assert.equal(await first.request("git.waiting"), undefined);
		assert.deepEqual(await first.request("git.push"), { "ref": "main", "ok": true, "url": ORIGIN });
		assert.equal(await first.request("git.waiting"), 0);
		assert.equal(git("--git-dir", bare, "rev-parse", "main"), await engine.headCommit());
		assert.equal(git("--git-dir", bare, "show", "main:a.txt"), "one");
		assert.ok(first.sent.length > 0 && first.sent.every((url) => url.startsWith(ORIGIN + "/")));

		// a pull brings the branch up to the repository's, its files written
		await theirs({ "a.txt": "one\ntwo\n", "b.txt": "new\n" });
		assert.equal((await first.request("git.pull"))["outcome"], "fast-forwarded");
		assert.deepEqual([await read("a.txt"), await read("b.txt")], ["one\ntwo\n", "new\n"]);
		assert.equal((await first.request("git.pull"))["outcome"], "up to date");

		// each moved on, different files: merged, both sides' files here
		await theirs({ "c.txt": "theirs\n" });
		await fs.promises.writeFile(`${DIR}/d.txt`, "mine\n");
		await engine.commitAll("mine");
		assert.equal(await first.request("git.waiting"), 1);
		assert.equal((await first.request("git.pull"))["outcome"], "merged");
		// (its own commit and the merge; the one both sides come from is listed once)
		assert.equal(await engine.waiting(), 2);
		assert.deepEqual((await engine.history()).map(({ oid }) => oid), [...new Set((await engine.history()).map(({ oid }) => oid))]);
		assert.deepEqual([await read("c.txt"), await read("d.txt")], ["theirs\n", "mine\n"]);
		assert.equal((await first.request("git.push"))["ok"], true);
		assert.equal(await first.request("git.waiting"), 0);

		// each changed the same lines: both marked in the file, and which file says why
		await theirs({ "a.txt": "one\ntheirs\n" });
		await fs.promises.writeFile(`${DIR}/a.txt`, "one\nmine, longer\n");
		await engine.commitAll("mine");

		const conflicted = await first.request("git.pull");

		assert.deepEqual([conflicted["outcome"], conflicted["conflicts"]], [
			"merge conflicts",
			["a.txt"]
		]);
		assert.deepEqual((await read("a.txt")).split("\n").map((line) => line.replace(/^([<>]{7}) .*$/u, "$1")), [
			"one",
			"<<<<<<<",
			"mine, longer",
			"=======",
			"theirs",
			">>>>>>>",
			""
		]);

		// a branch made and switched to; a push of it makes it there
		await fresh();

		const branching = editor();

		assert.deepEqual((await branching.request("git.branch", { "name": "feature" }))["all"], ["feature", "main"]);
		assert.equal((await branching.request("git.checkout", { "name": "other", "create": true }))["current"], "other");
		await fs.promises.writeFile(`${DIR}/a.txt`, "one, on other\n");
		await engine.commitAll("on other");
		assert.equal((await branching.request("git.push"))["ref"], "other");
		assert.equal(git("--git-dir", bare, "show", "other:a.txt"), "one, on other");

		// a refused push says the remote's reason, not only its status
		await assert.rejects(editor({ "refuse": "Permission to someone/repo.git denied to you." }).request("git.push"), /Permission to someone\/repo\.git denied/u);

		// a workspace that isn't a GitHub repository's has nowhere to push or pull
		await setConfig({
			"fs": fs,
			"dir": DIR,
			"path": "remote.origin.url",
			"value": undefined
		});
		await assert.rejects(branching.request("git.push"), /nowhere to push/u);
		await assert.rejects(branching.request("git.pull"), /nothing to bring it up to/u);
	} finally {
		await disk.rm(root, { "recursive": true, "force": true });
	}
}
