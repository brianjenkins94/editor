import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { WorkspaceFs } from "../workspace-fs";
import type { Back } from "./unpushed";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { LOADING } from "@brianjenkins94/editor-api/git";
import { serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { keptRunsDir, LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { fs as store } from "@zenfs/core";
import { callerFs } from "../../shared/fs-caller";
import * as gitEngine from "../git/git-engine";
import { ESLINT_CONFIGS, FALLTHROUGH_DEFAULTS, OVERRIDABLE_DEFAULTS } from "../workspace-fs/default-files";
import { bringLocalBack, EVERY_REPOSITORYS, keepLocal, repositoryThere } from "./elsewhere";
import { bringBack, keepUnpushed, NONE } from "./unpushed";

const workspaceStore = callerFs(store, "project");

export interface Project { "files"?: { "path": string; "contents"?: string; "bytes"?: Uint8Array }[]; "openEditors"?: string[]; "replace"?: boolean }

const SCAFFOLDING = new Set([
	"editor-ambient.d.ts",
	".silo",
	"node_modules",
	".git"
]);

async function clearWorkspace(vscode: typeof vscodeApi, root: string): Promise<void> {
	const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(root));
	const kept = (name: string): boolean => SCAFFOLDING.has(name) || OVERRIDABLE_DEFAULTS.has(name);

	const going = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => {
		const path: string | undefined = tab.input instanceof vscode.TabInputText
			? tab.input.uri.path
			: undefined;

		return path?.startsWith(root + "/") === true && !tab.isDirty && !kept(path.slice(root.length + 1).split("/")[0]);
	});

	await vscode.window.tabGroups.close(going);

	for (const [name] of entries) {
		if (!kept(name)) {
			await vscode.workspace.fs.delete(vscode.Uri.file(root + "/" + name), { "recursive": true, "useTrash": false }).then(undefined, () => { /* already gone */ });
		}
	}
}

export async function announceWorkspaceSettings(vscode: typeof vscodeApi, root: string, store: WorkspaceFs | undefined): Promise<void> {
	const dir = root + "/.vscode";
	const entries: [string, unknown][] = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir)).then((list) => list, () => []);
	const uris = entries.map(([name]) => vscode.Uri.file(dir + "/" + name)) as unknown as Parameters<WorkspaceFs["announce"]>[0];

	store?.announce(uris);
}

export async function openProject(vscode: typeof vscodeApi, root: string, log: Logger, { files = [], openEditors = [], replace = false }: Project): Promise<{ "back"?: Back; "kept"?: string }> {
	const encoder = new TextEncoder();
	const madeDirs = new Set<string>();

	let back: Back | undefined;
	let kept: string | undefined;

	if (replace) {
		const there = await repositoryThere(root);

		// (one whose load was cut short holds no one's work yet)
		if (!workspaceStore.existsSync(`${root}/${LOADING}`)) {
			kept = await keepUnpushed(vscode, root, log);
		}

		await keepLocal(vscode, root, there);

		await clearWorkspace(vscode, root);

		await vscode.workspace.fs.delete(vscode.Uri.file(root + "/.git"), { "recursive": true, "useTrash": false }).then(undefined, () => { /* none yet */ });

		const local = LOCAL_DIR.slice(LOCAL_DIR.lastIndexOf("/") + 1);
		const silo = LOCAL_DIR.slice(0, LOCAL_DIR.lastIndexOf("/"));

		for (const [dir, left] of [
			[
				silo,
				new Set([local])
			],
			[LOCAL_DIR, EVERY_REPOSITORYS]
		] as const) {
			for (const [name] of await vscode.workspace.fs.readDirectory(vscode.Uri.file(`${root}/${dir}`)).then((entries) => entries, () => [])) {
				if (!left.has(name)) {
					await vscode.workspace.fs.delete(vscode.Uri.file(`${root}/${dir}/${name}`), { "recursive": true, "useTrash": false }).then(undefined, () => { /* already gone */ });
				}
			}
		}

		const config = files.find(({ path }) => path === `${root}/.git/config`);
		const repo = (config === undefined
			? undefined
			: gitEngine.clonedRepo(config.bytes ?? config.contents ?? "")) ?? NONE;

		workspaceStore.mkdirSync(`${root}/${LOADING.slice(0, LOADING.lastIndexOf("/"))}`, { "recursive": true });
		// (naming it, so what's brought back is still its own if the load's cut short)
		workspaceStore.writeFileSync(`${root}/${LOADING}`, encoder.encode(repo));
		await bringLocalBack(vscode, root, repo);

		// (files in no repository, given to open, are opened as they're given)
		if (repo !== NONE || files.length === 0) {
			back = await bringBack(root, repo, log);
		}
	}

	for (const file of back === undefined
		? files
		: []) {
		const dir = file.path.slice(0, file.path.lastIndexOf("/"));

		if (dir.length > 0 && !madeDirs.has(dir)) {
			madeDirs.add(dir);
			workspaceStore.mkdirSync(dir, { "recursive": true });
		}

		workspaceStore.writeFileSync(file.path, file.bytes ?? encoder.encode(file.contents ?? ""));
	}

	if (replace) {
		const provided = new Set(back?.paths.map((path) => `${root}/${path}`) ?? files.map((file) => file.path));
		const providedAtRoot = (name: string): boolean => provided.has(root + "/" + name);
		const dropWritable = async (name: string): Promise<void> => {
			await Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.file(root + "/" + name), { "recursive": false, "useTrash": false })).catch(() => { /* not present */ });
		};

		for (const name of FALLTHROUGH_DEFAULTS) {
			if (!providedAtRoot(name)) {
				await dropWritable(name);
			}
		}

		if (!providedAtRoot(".gitignore")) {
			await vscode.workspace.fs.writeFile(vscode.Uri.file(root + "/.gitignore"), encoder.encode(gitEngine.DEFAULT_GITIGNORE));
		}

		if (back !== undefined || files.some((file) => file.path.startsWith(root + "/.git/"))) {
			await gitEngine.includeSilo();
		} else {
			await gitEngine.ensureRepo();
		}

		if (!ESLINT_CONFIGS.some((name) => providedAtRoot(name))) {
			for (const name of ESLINT_CONFIGS) {
				await dropWritable(name);
			}
		}

		workspaceStore.unlinkSync(`${root}/${LOADING}`);
	}

	for (const path of openEditors) {
		if (!workspaceStore.existsSync(path)) {
			log.info("openProject: not there to show", { "path": path });
			continue;
		}

		try {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path));

			await vscode.window.showTextDocument(document, { "preview": false });
		} catch (error) {
			log.error("openProject: show failed", {
				"path": path,
				"error": failureText(error)
			});
		}
	}

	void Promise.resolve(vscode.commands.executeCommand("workbench.view.explorer")).catch(() => undefined);
	log.info("openProject wrote sample", { "files": files.length });

	return { "back": back, "kept": kept };
}

export function followProjectSwitches(hub: Hub, open: (project: Project) => Promise<void>, log: Logger): void {
	let pendingProject: Project | undefined;
	let projectTimer: ReturnType<typeof setTimeout> | undefined;
	// (each load after the one before, so a load's clearing never deletes what the next one wrote)
	let loading = Promise.resolve();

	hub.subscribe("workbench.openProject", (data) => {
		pendingProject = data;

		clearTimeout(projectTimer);
		projectTimer = setTimeout(() => {
			const project = pendingProject;

			pendingProject = undefined;

			if (project !== undefined) {
				loading = loading.then(async () => open(project)).catch((error: unknown) => {
					log.error("openProject failed", {
						"error": failureText(error)
					});
				});
			}
		}, 150);
	});
}

export function serveOrigin(hub: Hub, log: Logger, root = "/workspace"): void {
	serve(hub, "git.origin", async () => {
		if (workspaceStore.existsSync(`${root}/${LOADING}`)) {
			log.warn("the workspace's last load didn't finish writing its files: it's no repository's until loaded again");

			return null;
		}

		const [owner, repo] = (await gitEngine.githubRepo())?.split("/") ?? [];

		return owner === undefined || repo === undefined
			? null
			: { "owner": owner, "repo": repo, "branch": (await gitEngine.branches()).current ?? "main" };
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, createRpcClient } = await import("@brianjenkins94/hub");
	const { log } = await import("@brianjenkins94/util/logger");

	const ROOT = "/workspace";

	// VS Code, stood in for what a load reaches of it.
	const vscode = {
		"Uri": {
			"file": (path: string) => ({ "path": path })
		},
		"TabInputText": class {},
		"window": {
			"tabGroups": {
				"all": [],
				"close": async () => Promise.resolve(undefined)
			},
			"showTextDocument": async () => Promise.resolve(undefined)
		},
		"commands": {
			"executeCommand": async () => Promise.resolve(undefined)
		},
		"workspace": {
			"textDocuments": [],
			"saveAll": async () => Promise.resolve(true),
			"openTextDocument": async () => Promise.resolve({}),
			"fs": {
				"readDirectory": async ({ path }: { "path": string }) => Promise.resolve(store.readdirSync(path).map((name) => [
					name,
					store.statSync(`${path}/${name}`).isDirectory()
						? 2
						: 1
				])),
				"rename": async (from: { "path": string }, to: { "path": string }) => store.promises.rename(from.path, to.path),
				"delete": async ({ path }: { "path": string }) => {
					store.rmSync(path, { "recursive": true });

					return Promise.resolve();
				},
				"writeFile": async ({ path }: { "path": string }, bytes: Uint8Array) => {
					store.writeFileSync(path, bytes);

					return Promise.resolve();
				}
			}
		}
	} as unknown as typeof vscodeApi;
	const files = [
		{ "path": `${ROOT}/.git/HEAD`, "contents": "ref: refs/heads/main\n" },
		{ "path": `${ROOT}/.git/config`, "contents": "[remote \"origin\"]\n\turl = https://github.com/someone/thing.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n" },
		{ "path": `${ROOT}/a.txt`, "contents": "a\n" }
	];
	const hub = createHub({ "id": "workbench" });
	const origin = async () => createRpcClient(hub).request("git.origin", undefined, { "timeoutMs": 5000 });

	store.mkdirSync(ROOT, { "recursive": true });
	serveOrigin(hub, log, ROOT);

	// a repository loaded is the one the workspace is bound to
	await openProject(vscode, ROOT, log, { "files": files, "replace": true });
	assert.deepEqual(await origin(), { "owner": "someone", "repo": "thing", "branch": "main" });

	// loaded again, it's as it was left: what isn't pushed isn't GitHub's to replace
	store.writeFileSync(`${ROOT}/a.txt`, "a, edited\n");
	store.mkdirSync(`${ROOT}/${keptRunsDir("local")}`, { "recursive": true });
	store.writeFileSync(`${ROOT}/${keptRunsDir("local")}/run.clp`, "kept");

	const { back } = await openProject(vscode, ROOT, log, { "files": files, "replace": true });

	assert.equal(store.readFileSync(`${ROOT}/a.txt`, "utf8"), "a, edited\n");
	assert.equal(store.readFileSync(`${ROOT}/${keptRunsDir("local")}/run.clp`, "utf8"), "kept");
	assert.equal(back.repo, "someone/thing");
	assert.deepEqual(await origin(), { "owner": "someone", "repo": "thing", "branch": "main" });

	// closed, the workspace is no repository's, and what's written there is as it was once that repository's closed again
	await openProject(vscode, ROOT, log, { "replace": true });
	assert.equal(await origin(), null);
	assert.equal(store.existsSync(`${ROOT}/a.txt`), false);
	store.writeFileSync(`${ROOT}/mine.txt`, "mine\n");
	assert.equal((await openProject(vscode, ROOT, log, { "files": files, "replace": true })).kept, NONE);
	assert.deepEqual(["a.txt", "mine.txt"].map((name) => store.existsSync(`${ROOT}/${name}`)), [true, false]);
	await openProject(vscode, ROOT, log, { "replace": true });
	assert.equal(store.readFileSync(`${ROOT}/mine.txt`, "utf8"), "mine\n");
	await openProject(vscode, ROOT, log, { "files": files, "replace": true });

	// a load cut short (as a closed browser's is, by never writing the rest) leaves the workspace no repository's, so it's
	// loaded again, not opened half there; here by a file it can't write, after its .git/config
	await assert.rejects(openProject(vscode, ROOT, log, {
		"files": [
			...files.map((file) => ({
				...file,
				"contents": file.contents.replace("someone/thing", "someone/other")
			})),
			{ "path": `${ROOT}/a.txt/b.txt`, "contents": "b\n" }
		],
		"replace": true
	}));
	assert.equal(store.existsSync(`${ROOT}/.git/config`), true);
	assert.equal(await origin(), null);
}
