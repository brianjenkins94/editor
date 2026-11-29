import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { fs as zenfs } from "@zenfs/core";
import diff3Merge from "diff3";
import { callerFs } from "../shared/fs-caller";
import { readHistory, writeHistory } from "./edit-history";
import * as git from "./git-engine";

const fs = callerFs(zenfs, "unpushed-work");

type Stored = string | { "base64": string };

interface KeptFile { "path": string; "base"?: Stored; "working"?: Stored; "history"?: string }

export interface Kept { "repo": string; "pushed"?: string; "at": string; "files": KeptFile[] }

export type Outcome = "restored" | "merged" | "conflict" | "same";

export interface Settled { "outcome": Outcome; "write"?: Uint8Array; "remove"?: true }

export interface Restored { "repo": string; "restored": string[]; "merged": string[]; "conflicts": string[] }

const strict = new TextDecoder("utf-8", { "fatal": true });

const LINES = /^.*(?:\r?\n|$)/gmu;

export const UNPUSHED = "unpushed";

export const keptPath = (root: string, repo: string): string => `${root}/${LOCAL_DIR}/${UNPUSHED}/${repo}.json`;

function count(paths: string[], what: string): string {
	return `${String(paths.length)} ${what}${paths.length === 1
		? ""
		: "s"}`;
}

export function restoredMessage({ repo, restored, merged, conflicts }: Restored): string {
	const all = [
		...restored,
		...merged,
		...conflicts
	];
	const since = [
		merged.length > 0
			? `${count(merged, "file")} merged with GitHub's changes`
			: "",
		conflicts.length > 0
			? `${count(conflicts, "file")} with conflicts to settle: ${conflicts.join(", ")}`
			: ""
	].filter((part) => part !== "");

	return `${repo}'s ${count(all, "unpushed change")} ${all.length === 1
		? "is"
		: "are"} back${since.length === 0
		? "."
		: `; ${since.join("; ")}.`}`;
}

function toBase64(bytes: Uint8Array): string {
	let text = "";

	for (let at = 0; at < bytes.length; at += 0x8000) {
		text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	}

	return btoa(text);
}

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

function textOf(bytes: Uint8Array): string | undefined {
	try {
		return strict.decode(bytes);
	} catch {
		return undefined;
	}
}

function stored(bytes: Uint8Array): Stored {
	return textOf(bytes) ?? {
		"base64": toBase64(bytes)
	};
}

function bytesOf(value: Stored | undefined): Uint8Array | undefined {
	if (value === undefined) {
		return undefined;
	}

	return typeof value === "string"
		? new TextEncoder().encode(value)
		: fromBase64(value.base64);
}

const same = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean => a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((byte, index) => byte === b[index]));

function lines(text: string): string[] {
	return text === ""
		? []
		: text.match(LINES)?.filter((line) => line !== "") ?? [];
}

export function mergeText(base: string, ours: string, theirs: string): { "text": string; "clean": boolean } {
	let text = "";
	let clean = true;

	for (const part of diff3Merge(lines(ours), lines(base), lines(theirs))) {
		if (part.ok !== undefined) {
			text += part.ok.join("");
		} else if (part.conflict !== undefined) {
			clean = false;
			text += `<<<<<<< unpushed\n${part.conflict.a.join("")}=======\n${part.conflict.b.join("")}>>>>>>> GitHub\n`;
		}
	}

	return { "text": text, "clean": clean };
}

export function settle(base: Uint8Array | undefined, ours: Uint8Array | undefined, current: Uint8Array | undefined): Settled {
	if (same(current, ours)) {
		return { "outcome": "same" };
	}

	if (same(current, base)) {
		return ours === undefined
			? { "outcome": "restored", "remove": true }
			: { "outcome": "restored", "write": ours };
	}

	if (ours === undefined) {
		return { "outcome": "conflict" };
	}

	const [baseText, ourText, theirText] = [
		base === undefined
			? ""
			: textOf(base),
		textOf(ours),
		current === undefined
			? ""
			: textOf(current)
	];

	if (baseText === undefined || ourText === undefined || theirText === undefined) {
		return { "outcome": "conflict", "write": ours };
	}

	const { text, clean } = mergeText(baseText, ourText, theirText);

	return {
		"outcome": clean ? "merged" : "conflict",
		"write": new TextEncoder().encode(text)
	};
}

const readBytes = async (path: string): Promise<Uint8Array | undefined> => fs.promises.readFile(path).then((data) => new Uint8Array(data.buffer, data.byteOffset, data.byteLength), () => undefined);

export async function keepUnpushed(vscode: typeof vscodeApi, root: string, log: Logger): Promise<number> {
	const repo = await git.githubRepo();

	if (repo === undefined) {
		return 0;
	}

	return log.span("editor.workbench.unpushed-work.keep", { "repo": repo }, async (span) => {
		const pushed = await git.pushedCommit();
		const unsaved = new Map(vscode.workspace.textDocuments.filter((document) => document.isDirty && document.uri.path.startsWith(`${root}/`)).map((document) => [
			document.uri.path.slice(root.length + 1),
			document.getText()
		]));
		const paths = [
			...new Set([
				...await git.unpushedPaths(pushed),
				...unsaved.keys()
			])
		].filter((path) => !path.startsWith(`${LOCAL_DIR}/`)).sort();
		const files: KeptFile[] = [];

		for (const path of paths) {
			const base = pushed === undefined
				? undefined
				: await git.bytesAt(path, pushed);
			const text = unsaved.get(path);
			const working = text === undefined
				? await readBytes(`${root}/${path}`)
				: new TextEncoder().encode(text);

			if (same(base, working) || (base === undefined && path === ".gitignore" && same(working, new TextEncoder().encode(git.DEFAULT_GITIGNORE)))) {
				continue;
			}

			const history = await readHistory(path);

			files.push({
				"path": path,
				...base === undefined
					? {}
					: {
							"base": stored(base)
						},
				...working === undefined
					? {}
					: {
							"working": stored(working)
						},
				...history === null
					? {}
					: {
							"history": toBase64(history)
						}
			});
		}

		const at = keptPath(root, repo);

		if (files.length === 0) {
			await fs.promises.rm(at, { "force": true });
			span.end({ "count": 0 });

			return 0;
		}

		const kept: Kept = {
			"repo": repo,
			...pushed === undefined
				? {}
				: { "pushed": pushed },
			"at": new Date().toISOString(),
			"files": files
		};
		const json = JSON.stringify(kept, null, "\t");

		await fs.promises.mkdir(at.slice(0, at.lastIndexOf("/")), { "recursive": true });
		await fs.promises.writeFile(at, json);
		span.end({ "count": files.length, "bytes": json.length });

		return files.length;
	});
}

export async function restoreUnpushed(root: string, log: Logger): Promise<Restored | undefined> {
	const repo = await git.githubRepo();
	const at = repo === undefined
		? undefined
		: keptPath(root, repo);
	const json = at === undefined
		? undefined
		: await fs.promises.readFile(at, "utf8").catch(() => undefined);

	if (repo === undefined || at === undefined || json === undefined) {
		return undefined;
	}

	return log.span("editor.workbench.unpushed-work.restore", { "repo": repo }, async (span) => {
		const kept = JSON.parse(json) as Kept;
		const done: Restored = {
			"repo": repo,
			"restored": [],
			"merged": [],
			"conflicts": []
		};

		for (const file of kept.files) {
			const full = `${root}/${file.path}`;
			const settled = settle(bytesOf(file.base), bytesOf(file.working), await readBytes(full));

			if (settled.write !== undefined) {
				await fs.promises.mkdir(full.slice(0, full.lastIndexOf("/")), { "recursive": true });
				await fs.promises.writeFile(full, settled.write);
			} else if (settled.remove === true) {
				await fs.promises.rm(full, { "force": true });
			}

			if (file.history !== undefined) {
				await writeHistory(file.path, fromBase64(file.history));
			}

			if (settled.outcome === "restored" || settled.outcome === "same") {
				done.restored.push(file.path);
			} else if (settled.outcome === "merged") {
				done.merged.push(file.path);
			} else {
				done.conflicts.push(file.path);
			}
		}

		await fs.promises.rm(at, { "force": true });
		span.end({ "count": kept.files.length, "merged": done.merged.length, "conflicts": done.conflicts.length });

		return done;
	});
}
