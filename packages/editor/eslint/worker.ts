import type { ESLint, Linter } from "eslint";
import type { Wanted } from "../npm/install";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { configure, InMemory } from "@zenfs/core";
import { sharedMount } from "../shared/shared-mount";

// What ESLint's worker starts with: the workspace, the store the session's runs share (D-7), and the word that says
// the workspace's packages are pinned.
export interface Begun { "buffer": SharedArrayBuffer; "store": SharedArrayBuffer; "disk": SharedArrayBuffer; "tmp": SharedArrayBuffer; "synced": SharedArrayBuffer }

// A file to lint, as it's open in the editor; `fix`, to have its text with what ESLint can fix fixed.
export interface Linting { "id": number; "file": string; "text": string; "fix"?: boolean }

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

// Where ESLint looks for a config, from the workspace's root, in its order: the names that are ES modules (D-57).
const CONFIG_FILES = [
	"eslint.config.js",
	"eslint.config.mjs",
	"eslint.config.ts",
	"eslint.config.mts"
];

// The project of a workspace with no tsconfig.json, which the type-aware rules read as they'd read its own: every file in
// it, as the TypeScript server takes a file that's in no project.
const STAND_IN = {
	"compilerOptions": {
		"allowJs": true,
		"jsx": "preserve",
		"module": "esnext",
		"moduleResolution": "bundler",
		"noEmit": true,
		"skipLibCheck": true,
		"target": "esnext"
	},
	"include": ["/workspace/**/*"],
	"exclude": ["/workspace/**/node_modules"]
};

function standIn(): Linter.Config[] {
	if (fs.existsSync("/workspace/tsconfig.json")) {
		return [];
	}

	fs.writeFileSync("/eslint/tsconfig.json", JSON.stringify(STAND_IN));

	return [
		{
			"files": ["**/*.{ts,tsx,mts,cts}"],
			"languageOptions": {
				"parserOptions": { "projectService": false, "project": "/eslint/tsconfig.json" }
			}
		}
	];
}

// The bundle, run here, with Node's built-ins from almostnode, and the files it reads beside it written where it looks
// for them. Then the workspace's own config, in almostnode: its import of util/eslint is the bundle's config, and what
// else it imports is installed as a program's is (F-48). Loaded once.
async function load({ buffer, store, disk, tmp, synced }: Begun): Promise<Bundled> {
	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": sharedMount(buffer),
			"/tmp": sharedMount(tmp)
		}
	});

	const [{ Runtime }, { compiledIn, installer }, { Store }, { Disk }] = await Promise.all([
		import("almostnode/runtime"),
		import("../npm/install"),
		import("../npm/store"),
		import("../npm/disk")
	]);
	const shared = new Store(store);
	const runtime = new Runtime({
		"cwd": "/workspace",
		"install": installer("/workspace", shared, new Disk(disk), new Int32Array(synced), function(wanted) {
			const done = new SharedArrayBuffer(4);

			say({ "fetch": wanted, "done": done });
			Atomics.wait(new Int32Array(done), 0, 0);
		}),
		"compiled": compiledIn(shared, new Disk(disk)),
		"modules": { "@brianjenkins94/util/eslint": "/eslint/config.mjs" }
	});
	const site = new URL("../eslint/", location.href);
	const files = await (await fetch(new URL("files.json", site))).json() as Record<string, string>;

	for (const [file, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(`/eslint/${file}`), { "recursive": true });
		fs.writeFileSync(`/eslint/${file}`, text);
	}

	Object.assign(globalThis, {
		"__nodeBuiltin": runtime.requireFrom("/eslint/bundle.mjs"),
		"__bundleBase": "file:///eslint/bundle.mjs"
	});

	const bundled = await import(/* @vite-ignore */ new URL("bundle.mjs", site).href) as Bundled;

	// (the bundle's config, as a module almostnode has; and an import of the workspace's, which waits for one that awaits)
	Object.assign(globalThis, { "__bundledConfig": bundled.config });
	fs.writeFileSync("/eslint/config.mjs", "export default globalThis.__bundledConfig;\n");
	fs.writeFileSync("/eslint/import.mjs", "export default (file) => import(file);\n");

	const config = [
		...bundled.config,
		...standIn()
	];
	const file = CONFIG_FILES.map((name) => `/workspace/${name}`).find((path) => fs.existsSync(path));

	if (file === undefined) {
		return { "ESLint": bundled.ESLint, "config": config };
	}

	const imported = await (runtime.requireFrom("/eslint/import.mjs")("/eslint/import.mjs") as { "default": (file: string) => Promise<{ "default": Linter.Config | Linter.Config[] }> }).default(file);

	return {
		"ESLint": bundled.ESLint,
		"config": [
			...config,
			...[imported.default].flat()
		]
	};
}

// One ESLint that only lints, whose messages are the text's as it is, and one made when a fix is first asked for: the
// editor's config, then the workspace's, so the workspace's wins where they differ (D-49).
async function made(loaded: Promise<Bundled>, fix: boolean): Promise<ESLint> {
	const { ESLint, config } = await loaded;

	return new ESLint({
		"cwd": "/workspace",
		"overrideConfigFile": true,
		"overrideConfig": config,
		"fix": fix
	});
}

let loaded: Promise<Bundled> | undefined;
let linting: Promise<ESLint> | undefined;
let fixing: Promise<ESLint> | undefined;

addEventListener("message", function(event: MessageEvent) {
	const data = event.data as Begun | Linting;

	if ("buffer" in data) {
		loaded = load(data);
		linting = made(loaded, false);

		return;
	}

	if (data.fix === true) {
		fixing ??= made(loaded, true);
	}

	void (async function() {
		try {
			const [result] = await (await (data.fix === true
				? fixing
				: linting)).lintText(data.text, { "filePath": data.file, "warnIgnored": false });

			say({
				"id": data.id,
				"output": result?.output,
				"messages": (result?.messages ?? []).map(({ line, column, endLine, endColumn, message, ruleId, severity, fix }) => ({
					"line": line,
					"column": column,
					"endLine": endLine,
					"endColumn": endColumn,
					"message": message,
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
