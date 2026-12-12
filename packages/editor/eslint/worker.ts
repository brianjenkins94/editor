import type { ESLint } from "eslint";
import type { Wanted } from "../run/install";
import { configure, InMemory, SingleBuffer } from "@zenfs/core";

// What ESLint's worker starts with: the workspace, the store the session's runs share (D-7), and the word that says
// the workspace's packages are pinned.
export interface Begun { "buffer": SharedArrayBuffer; "store": SharedArrayBuffer; "tmp": SharedArrayBuffer; "synced": SharedArrayBuffer }

// A file to lint, as it's open in the editor.
export interface Linting { "id": number; "file": string; "text": string }

// One problem ESLint found, as it reports it.
export interface Message { "line": number; "column": number; "endLine"?: number; "endColumn"?: number; "message": string; "ruleId": string | null; "severity": number }

// What the worker says: a package's tree to fetch while it waits, or what a lint found.
export type Said = { "fetch": Wanted[]; "done": SharedArrayBuffer } | { "id": number; "messages": Message[] } | { "id": number; "error": string };

function say(said: Said): void {
	postMessage(said);
}

// ESLint as the workspace installs it, in almostnode, loaded once: its config is found from the workspace's root, as
// npx eslint finds it, and kept with what it loaded for every file after.
async function load({ buffer, store, tmp, synced }: Begun): Promise<ESLint> {
	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": { "backend": SingleBuffer, "buffer": buffer },
			"/tmp": { "backend": SingleBuffer, "buffer": tmp }
		}
	});

	const [{ Runtime }, { compiledIn, installer }, { Store }] = await Promise.all([import("almostnode/runtime"), import("../run/install"), import("../run/store")]);
	const shared = new Store(store);
	const packages = new Runtime(undefined, {
		"cwd": "/workspace",
		"install": installer("/workspace", shared, new Int32Array(synced), function(wanted) {
			const done = new SharedArrayBuffer(4);

			say({ "fetch": wanted, "done": done });
			Atomics.wait(new Int32Array(done), 0, 0);
		}),
		"compiled": compiledIn(shared)
	});
	const eslint = packages.requireFrom("/workspace/[eslint]")("eslint") as typeof import("eslint");

	// (a .ts config imported as the runtime compiles it, not through jiti)
	return new eslint.ESLint({
		"cwd": "/workspace",
		"flags": ["unstable_native_nodejs_ts_config"]
	});
}

let eslint: Promise<ESLint> | undefined;

addEventListener("message", function(event: MessageEvent) {
	const data = event.data as Begun | Linting;

	if ("buffer" in data) {
		eslint = load(data);

		return;
	}

	void (async function() {
		try {
			const [result] = await (await eslint).lintText(data.text, { "filePath": data.file, "warnIgnored": false });

			say({
				"id": data.id,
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
