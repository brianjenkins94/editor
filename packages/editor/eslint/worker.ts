import type { ESLint, Linter } from "eslint";
import type { Wanted } from "../npm/install";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { configure, InMemory, vfs } from "@zenfs/core";
import madeBy from "editor:eslint-made-by";
import { sharedMount } from "../shared/shared-mount";
import { bundleSite } from "./bundle-site";
import { OWN, WORKSPACE } from "./roots";
import { tell, watching } from "./watched";

// What ESLint's worker starts with: the workspace, the store the session's runs share (D-7), and the word that says
// the workspace's packages are pinned.
export interface Begun { "buffer": SharedArrayBuffer; "store": SharedArrayBuffer; "disk": SharedArrayBuffer; "tmp": SharedArrayBuffer; "synced": SharedArrayBuffer }

// Another editor's workspace, one opened in this one's page, held at a root of its own, and let go as that editor closes
// (F-240).
export interface Joins { "joins": string; "workspace": SharedArrayBuffer }

export interface Leaves { "leaves": string }

// A file to lint, as it's open in the editor whose workspace is at `root`; `fix`, to have its text with what ESLint can
// fix fixed; and what changed there since the last.
export interface Linting { "id": number; "root": string; "file": string; "text": string; "fix"?: boolean; "changed": string[] }

// One problem ESLint found, as it reports it.
export interface Message { "line": number; "column": number; "endLine"?: number; "endColumn"?: number; "message": string; "ruleId": string | null; "severity": number; "fixable"?: true }

// What the worker says: a package's tree to fetch while it waits, or what a lint found, and the fixed text when it fixed
// any.
export type Said = { "fetch": Wanted[]; "done": SharedArrayBuffer } | { "id": number; "messages": Message[]; "output"?: string } | { "id": number; "error": string };

function say(said: Said): void {
	postMessage(said);
}

// What the editor's build bundles (build/eslint.ts): ESLint, and the config every file is linted with, util/eslint's.
interface Bundled { "ESLint": typeof ESLint; "config": Linter.Config[] }

// ESLint, and the config each workspace's files are linted with, by its root.
interface Loaded { "ESLint": typeof ESLint; "configOf": (root: string) => Promise<Linter.Config[]> }

const TYPESCRIPT = ["**/*.{ts,tsx,mts,cts}"];

// Where ESLint looks for a config, from the workspace's root, in its order: the names that are ES modules (D-57).
const CONFIG_FILES = [
	"eslint.config.js",
	"eslint.config.mjs",
	"eslint.config.ts",
	"eslint.config.mts"
];

// The project of a workspace with no tsconfig.json, which the type-aware rules read as they'd read its own: every file in
// it, as the TypeScript server takes a file that's in no project.
const standIn = (root: string) => ({
	"compilerOptions": {
		"allowJs": true,
		"jsx": "preserve",
		"module": "esnext",
		"moduleResolution": "bundler",
		"noEmit": true,
		"skipLibCheck": true,
		"target": "esnext"
	},
	"include": [`${root}/**/*`],
	"exclude": [`${root}/**/node_modules`]
});

function projectOf(root: string): Linter.Config[] {
	const parserOptions: Record<string, unknown> = { "tsconfigRootDir": root };

	if (!fs.existsSync(`${root}/tsconfig.json`)) {
		const project = `/eslint/projects${root}/tsconfig.json`;

		fs.mkdirSync(path.dirname(project), { "recursive": true });
		fs.writeFileSync(project, JSON.stringify(standIn(root)));
		Object.assign(parserOptions, { "projectService": false, "project": project });
	}

	return [
		{
			"files": TYPESCRIPT,
			"languageOptions": { "parserOptions": parserOptions }
		}
	];
}

function hold(root: string, workspace: SharedArrayBuffer): void {
	fs.mkdirSync(root, { "recursive": true });
	vfs.mount(root, sharedMount(workspace));
}

// The bundle, run here, with Node's built-ins from almostnode, and the files it reads beside it written where it looks
// for them. Then a workspace's own config, in almostnode: its import of util/eslint is the bundle's config, and what else
// it imports is installed as a program's is (F-48). Loaded once.
async function load({ buffer, store, disk, tmp, synced }: Begun): Promise<Loaded> {
	await configure({
		"mounts": {
			"/": InMemory,
			"/tmp": sharedMount(tmp)
		}
	});
	hold(OWN, buffer);

	const [{ Runtime }, { compiledIn, installer }, { Store }, { Disk }] = await Promise.all([
		import("almostnode/runtime"),
		import("../npm/install"),
		import("../npm/store"),
		import("../npm/disk")
	]);
	const shared = new Store(store);
	// (another editor's workspace joins with its packages pinned, so nothing here waits on that)
	const runtimeOf = (root: string) => new Runtime({
		"cwd": root,
		"install": installer(root, shared, new Disk(disk), root === OWN
			? new Int32Array(synced)
			: undefined, function(wanted) {
			const done = new SharedArrayBuffer(4);

			say({ "fetch": wanted, "done": done });
			Atomics.wait(new Int32Array(done), 0, 0);
		}),
		"compiled": compiledIn(shared, new Disk(disk)),
		"modules": { "@brianjenkins94/util/eslint": "/eslint/config.mjs" }
	});
	const runtime = runtimeOf(OWN);
	const site = await bundleSite(location.href, madeBy);
	const files = await (await fetch(new URL("files.json", site))).json() as Record<string, string>;

	for (const [file, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(`/eslint/${file}`), { "recursive": true });
		fs.writeFileSync(`/eslint/${file}`, text);
	}

	Object.assign(globalThis, {
		"__nodeBuiltin": runtime.requireFrom("/eslint/bundle.mjs"),
		"__bundleBase": "file:///eslint/bundle.mjs",
		"__bundleWatching": watching
	});

	const bundled = await import(/* @vite-ignore */ new URL("bundle.mjs", site).href) as Bundled;

	// (the bundle's config, as a module almostnode has; and an import of the workspace's, which waits for one that awaits)
	Object.assign(globalThis, { "__bundledConfig": bundled.config });
	fs.writeFileSync("/eslint/config.mjs", "export default globalThis.__bundledConfig;\n");
	fs.writeFileSync("/eslint/import.mjs", "export default (file) => import(file);\n");

	return {
		"ESLint": bundled.ESLint,
		"configOf": async function(root) {
			const config = [...bundled.config, ...projectOf(root)];
			const file = CONFIG_FILES.map((name) => `${root}/${name}`).find((path) => fs.existsSync(path));

			if (file === undefined) {
				return config;
			}

			const from = root === OWN
				? runtime
				: runtimeOf(root);
			const imported = await (from.requireFrom("/eslint/import.mjs")("/eslint/import.mjs") as { "default": (file: string) => Promise<{ "default": Linter.Config | Linter.Config[] }> }).default(file);

			return [...config, ...[imported.default].flat()];
		}
	};
}

// One ESLint that only lints, whose messages are the text's as it is, and one made when a fix is first asked for: the
// editor's config, then the workspace's, so the workspace's wins where they differ (D-49).
async function made(root: string, config: Promise<Linter.Config[]>, fix: boolean): Promise<ESLint> {
	const { ESLint } = await loaded;

	return new ESLint({
		"cwd": root,
		"overrideConfigFile": true,
		"overrideConfig": await config,
		"fix": fix
	});
}

interface Workspace { "config": Promise<Linter.Config[]>; "linting"?: Promise<ESLint>; "fixing"?: Promise<ESLint> }

const workspaces = new Map<string, Workspace>();
let loaded: Promise<Loaded> | undefined;

// (its config is read as its first file is linted)
function linterOf(root: string, fix: boolean): Promise<ESLint> {
	if (!workspaces.has(root)) {
		workspaces.set(root, { "config": loaded.then(({ configOf }) => configOf(root)) });
	}

	const workspace = workspaces.get(root);

	const kind = fix
		? "fixing"
		: "linting";

	workspace[kind] ??= made(root, workspace.config, fix);

	return workspace[kind];
}

// (a path the editor whose workspace it is knows)
const pathIn = (root: string, file: string): string => root + file.slice(WORKSPACE.length);

addEventListener("message", function(event: MessageEvent) {
	const data = event.data as Begun | Joins | Leaves | Linting;

	if ("buffer" in data) {
		loaded = load(data);

		return;
	}

	if ("joins" in data) {
		loaded = loaded.then(function(its) {
			hold(data.joins, data.workspace);

			return its;
		});

		return;
	}

	if ("leaves" in data) {
		workspaces.delete(data.leaves);
		void loaded.then(function() {
			vfs.umountSync(data.leaves);
		});

		return;
	}

	const { root } = data;

	void (async function() {
		try {
			const linter = await linterOf(root, data.fix === true);

			for (const file of data.changed) {
				tell(pathIn(root, file));
			}

			const [result] = await linter.lintText(data.text, { "filePath": pathIn(root, data.file), "warnIgnored": false });

			say({
				"id": data.id,
				"output": result?.output,
				"messages": (result?.messages ?? []).map(({ line, column, endLine, endColumn, message, ruleId, severity, fix }) => ({
					"line": line,
					"column": column,
					"endLine": endLine,
					"endColumn": endColumn,
					"message": message.replaceAll(root, WORKSPACE),
					"ruleId": ruleId,
					"severity": severity,
					...fix === undefined
						? {}
						: { "fixable": true as const }
				}))
			});
		} catch (error) {
			say({
				"id": data.id,
				"error": error instanceof Error
					? error.stack ?? error.message
					: String(error)
			});
		}
	})();
});
