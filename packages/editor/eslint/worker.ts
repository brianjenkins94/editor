import type { ESLint } from "eslint";
import type { Wanted } from "../run/install";
import { configure, InMemory, SingleBuffer } from "@zenfs/core";

// What ESLint's worker starts with: the workspace, the store the session's runs share (D-7), and the word that says
// the workspace's packages are pinned.
export interface Begun { "buffer": SharedArrayBuffer; "store": SharedArrayBuffer; "disk": SharedArrayBuffer; "tmp": SharedArrayBuffer; "synced": SharedArrayBuffer }

// A file to lint, as it's open in the editor; `fix`, to have its text with what ESLint can fix fixed.
export interface Linting { "id": number; "file": string; "text": string; "fix"?: boolean }

// One problem ESLint found, as it reports it.
export interface Message { "line": number; "column": number; "endLine"?: number; "endColumn"?: number; "message": string; "ruleId": string | null; "severity": number }

// What the worker says: a package's tree to fetch while it waits, or what a lint found, and the fixed text when it fixed
// any.
export type Said = { "fetch": Wanted[]; "done": SharedArrayBuffer } | { "id": number; "messages": Message[]; "output"?: string } | { "id": number; "error": string };

function say(said: Said): void {
	postMessage(said);
}

// ESLint as the workspace installs it, in almostnode, loaded once.
async function load({ buffer, store, disk, tmp, synced }: Begun): Promise<typeof import("eslint")> {
	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": { "backend": SingleBuffer, "buffer": buffer },
			"/tmp": { "backend": SingleBuffer, "buffer": tmp }
		}
	});

	const [{ Runtime }, { compiledIn, installer }, { Store }, { Disk }] = await Promise.all([
		import("almostnode/runtime"),
		import("../run/install"),
		import("../run/store"),
		import("../run/disk")
	]);
	const shared = new Store(store);
	const packages = new Runtime({
		"cwd": "/workspace",
		"install": installer("/workspace", shared, new Disk(disk), new Int32Array(synced), function(wanted) {
			const done = new SharedArrayBuffer(4);

			say({ "fetch": wanted, "done": done });
			Atomics.wait(new Int32Array(done), 0, 0);
		}),
		"compiled": compiledIn(shared)
	});

	return packages.requireFrom("/workspace/[eslint]")("eslint") as typeof import("eslint");
}

// One ESLint that only lints, whose messages are the text's as it is, and one made when a fix is first asked for: its
// config is found from the workspace's root, as npx eslint finds it, and kept with what it loaded for every file after.
// (a .ts config imported as the runtime compiles it, not through jiti)
async function made(loaded: Promise<typeof import("eslint")>, fix: boolean): Promise<ESLint> {
	return new (await loaded).ESLint({
		"cwd": "/workspace",
		"flags": ["unstable_native_nodejs_ts_config"],
		"fix": fix
	});
}

let loaded: Promise<typeof import("eslint")> | undefined;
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
				"messages": (result?.messages ?? []).map(({ line, column, endLine, endColumn, message, ruleId, severity }) => ({
					"line": line,
					"column": column,
					"endLine": endLine,
					"endColumn": endColumn,
					"message": message,
					"ruleId": ruleId,
					"severity": severity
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
