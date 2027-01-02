import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { Change, CodeEdit } from "./code-edits";
import { REFS_DIR } from "@brianjenkins94/editor-api/git";
import { serve } from "@brianjenkins94/hub";
import { notifications } from "@brianjenkins94/monaco-vscode-api/main";
import { open as openCompacted } from "@brianjenkins94/util/clp";
import { CODE } from "../../shared/test-selection";
import { unifiedDiff } from "../git/git-service";
import { applied, changesOf, unparsedAt } from "./code-edits";

const ROOT = "/workspace";

const READ_LINES = 2000;
const LINE_CHARACTERS = 2000;

const GREP_RESULTS = 200;
// (a line longer than this is shown from just before its match)
const GREP_CHARACTERS = 300;
const GLOB_RESULTS = 500;

const GREP_BYTES = 1_000_000;

// (how long a save is asked for again, and how often)
const SAVE_MS = 15_000;
const SAVE_RETRY_MS = 250;

// (how much of what an edit changed its answer shows)
const DIFF_CHARACTERS = 4000;

// (how many refused batches of replacements are kept, to be put right)
const REFUSED = 10;

const EXCLUDE = "{**/node_modules/**,**/.git/**}";

// (kept runs and evidence quote the code they're of)
const EXCLUDE_REFS = `{**/node_modules/**,**/.git/**,.silo/**,${REFS_DIR}/**}`;

function excludeFor(pattern: string): string | null {
	// (nothing left out: VS Code's own excludes, files.exclude, hide node_modules from what names it)
	if (/\.silo\/|node_modules|\.git\//u.test(pattern)) {
		return null;
	}

	return pattern.startsWith(REFS_DIR + "/")
		? EXCLUDE
		: EXCLUDE_REFS;
}

// The folder a glob keeps to in one of node_modules' packages, or undefined.
function packageFolderOf(pattern: string): string | undefined {
	const [fixed] = /^(?:[^*?{[/]+\/)*/u.exec(pattern);

	return /^node_modules\/(?:@[^/]+\/)?[^@/][^/]*\//u.test(fixed)
		? fixed.slice(0, -1)
		: undefined;
}

// Whether the save changed more than the edit did: what ESLint can fix in the file is fixed as it's saved (F-114), so its
// lines may not be where they were.
export async function saveDocument(document: vscodeApi.TextDocument, file: string): Promise<boolean> {
	const edited = document.getText();
	const until = Date.now() + SAVE_MS;

	// (VS Code drops a save whose code actions' providers change as it's made, as they do while it opens files, and one made
	// while another of the file's is under way: saved by that one, it isn't dirty)
	while (!await document.save() && document.isDirty) {
		if (Date.now() > until) {
			throw new Error(`${file} was edited, but VS Code didn't save it in ${String(SAVE_MS / 1000)} s: the change is in its editor, unsaved`);
		}

		await new Promise(function(resolve) {
			setTimeout(resolve, SAVE_RETRY_MS);
		});
	}

	return document.getText() !== edited;
}

function shortened(line: string, at: number): string {
	const from = Math.max(0, Math.min(at - GREP_CHARACTERS / 3, line.length - GREP_CHARACTERS));

	return (from > 0
		? "…"
		: "") + line.slice(from, from + GREP_CHARACTERS) + (from + GREP_CHARACTERS < line.length
		? "…"
		: "");
}

function occurrences(text: string, old: string): number[] {
	const at: number[] = [];

	for (let index = text.indexOf(old); index !== -1; index = text.indexOf(old, index + old.length)) {
		at.push(index);
	}

	return at;
}

export function installWorkspaceTools(vscode: typeof vscodeApi, hub: Hub, fix: ((file: string, text: string) => Promise<string>) | undefined): void {
	const decoder = new TextDecoder();

	const uriOf = (path: unknown): vscodeApi.Uri => {
		if (typeof path !== "string" || path === "") {
			throw new TypeError("a path: relative to the workspace, or absolute under it");
		}

		const absolute = vscode.Uri.joinPath(vscode.Uri.file(ROOT), path.startsWith(ROOT)
			? path.slice(ROOT.length)
			: path).path;

		if (absolute !== ROOT && !absolute.startsWith(ROOT + "/")) {
			throw new Error(`${path} is outside the workspace (${ROOT})`);
		}

		return vscode.Uri.file(absolute);
	};

	const relative = (uri: vscodeApi.Uri): string => vscode.workspace.asRelativePath(uri, false);
	const textOf = async (uri: vscodeApi.Uri): Promise<{ "text": string; "dirty": boolean }> => {
		const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());

		if (open?.isDirty === true) {
			return {
				"text": open.getText(),
				"dirty": open.isDirty
			};
		}

		try {
			return {
				"text": decoder.decode(await vscode.workspace.fs.readFile(uri)),
				"dirty": false
			};
		} catch {
			throw new Error(`${relative(uri)} doesn't exist`);
		}
	};

	// (a compacted file, as a kept run is, reads as the records in it, a line of JSON each)
	const recordsOf = async (uri: vscodeApi.Uri): Promise<string> => {
		const archive = await openCompacted(await vscode.workspace.fs.readFile(uri) as Uint8Array<ArrayBuffer>);

		return (await archive.records()).map((record) => JSON.stringify(record)).join("\n");
	};

	// Where an edit is to in a file, and what goes there: in code by what's there (code-edits.ts), and in anything else, code
	// that doesn't parse as it is among it, by its text.
	const changesFor = async (uri: vscodeApi.Uri, text: string, { "in": within, old, "new": replacement, at, all, count }: Record<string, unknown>): Promise<Change[]> => {
		const named = within !== undefined || at !== undefined;

		if (typeof replacement !== "string" || (old === undefined
			? within === undefined
			: typeof old !== "string" || old === "") || (at !== undefined && at !== "before" && at !== "after")) {
			throw new TypeError("it takes { path, old, new } or { path, in, new }: the code to replace or the name of what it's to, and what goes there, or before or after it with at");
		}

		const wanted = typeof count === "number"
			? count
			: all === true
				? "any"
				: 1;

		if (CODE.test(uri.path)) {
			const { "default": ts } = await import("typescript");

			if (named || unparsedAt(ts, uri.path, text) === undefined) {
				return changesOf(ts, relative(uri), text, {
					"in": within,
					"old": old,
					"new": replacement,
					"at": at
				} as CodeEdit, wanted);
			}
		} else if (named) {
			throw new Error(`${relative(uri)} isn't code, so nothing in it is found by its name: say the text to replace, as old`);
		}

		const places = occurrences(text, old as string);

		if (places.length === 0) {
			throw new Error(`the text to replace isn't in ${relative(uri)} (it must match exactly — whitespace too)`);
		}

		if (wanted !== "any" && places.length !== wanted) {
			throw new Error(`the text to replace is in ${relative(uri)} ${String(places.length)} times, not ${String(wanted)}: give more of it around the one meant, or { all: true } for every one`);
		}

		return places.map((start) => ({ "start": start, "end": start + (old as string).length, "text": replacement }));
	};

	// Why an edit isn't made: the file parsed, and wouldn't after it.
	const wouldBreak = async (uri: vscodeApi.Uri, before: string, after: string): Promise<string | undefined> => {
		if (!CODE.test(uri.path)) {
			return undefined;
		}

		const { "default": ts } = await import("typescript");
		const broken = unparsedAt(ts, uri.path, after);

		return broken === undefined || unparsedAt(ts, uri.path, before) !== undefined
			? undefined
			: `${relative(uri)} wouldn't parse with it: ${broken}`;
	};

	const shownDiff = (path: string, before: string, after: string): string => {
		const diff = unifiedDiff(path, before, after);

		return diff.length > DIFF_CHARACTERS
			? `${diff.slice(0, DIFF_CHARACTERS)}…\n(more: git_diff has it all)\n`
			: diff;
	};

	const applyAndSave = async (uri: vscodeApi.Uri, edits: (document: vscodeApi.TextDocument) => { "range": vscodeApi.Range; "text": string }[]): Promise<{ "fixedOnSave"?: true }> => {
		const document = await vscode.workspace.openTextDocument(uri);
		const edit = new vscode.WorkspaceEdit();

		for (const { range, text } of edits(document)) {
			edit.replace(uri, range, text);
		}

		if (!await vscode.workspace.applyEdit(edit)) {
			throw new Error(`${relative(uri)} couldn't be edited`);
		}

		return await saveDocument(document, relative(uri))
			? { "fixedOnSave": true }
			: {};
	};

	// (a file's writes and edits, one at a time, each on the text the one before left: two at once each found its place in
	// the same text, and the fix-on-save one's save applied put back the text from before the other)
	const turns = new Map<string, Promise<unknown>>();
	const inTurn = <T>(handler: (args: unknown) => Promise<T>) => function(args: unknown): Promise<T> {
		const key = uriOf((args as { "path"?: unknown } | undefined)?.path).path;
		const turn = (turns.get(key) ?? Promise.resolve()).then(() => handler(args));

		turns.set(key, turn.catch(() => undefined));

		return turn;
	};

	// (what the notification center holds, as a person reads it there)
	serve(hub, "notifications.list", () => notifications());

	serve(hub, "files.read", async (args) => {
		// (`whole` leaves a long line uncut, as a kept run is read to be parsed)
		const { path, offset, limit, whole } = (args ?? {}) as { "path"?: unknown; "offset"?: unknown; "limit"?: unknown; "whole"?: unknown };
		const uri = uriOf(path);
		const { text, dirty } = uri.path.endsWith(".clp")
			? { "text": await recordsOf(uri), "dirty": false }
			: await textOf(uri);
		const lines = text.split("\n");
		const from = typeof offset === "number" && offset > 1
			? Math.floor(offset)
			: 1;
		const count = typeof limit === "number" && limit > 0
			? Math.floor(limit)
			: READ_LINES;
		const shown = lines.slice(from - 1, from - 1 + count);
		const width = String(from + shown.length - 1).length;

		return {
			"path": relative(uri),
			"lines": lines.length,
			"from": from,
			"to": from + shown.length - 1,
			"dirty": dirty,
			"content": shown.map((line, index) => `${String(from + index).padStart(width)}\t${line.length > LINE_CHARACTERS && whole !== true
				? line.slice(0, LINE_CHARACTERS) + "…"
				: line}`).join("\n")
		};
	});

	serve(hub, "files.write", inTurn(async (args) => {
		const { path, content } = (args ?? {}) as { "path"?: unknown; "content"?: unknown };
		const uri = uriOf(path);

		if (typeof content !== "string") {
			throw new TypeError("files.write takes { path, content }: the file's whole text");
		}

		const exists = await vscode.workspace.fs.stat(uri).then(() => true, () => false);

		// (fixed before it's made, not opened to be saved: a file VS Code holds open is still there to TypeScript once deleted)
		if (!exists) {
			const text = CODE.test(uri.path)
				? await fix?.(uri.path, content).catch(() => content) ?? content
				: content;

			await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));

			return {
				"path": relative(uri),
				"created": true,
				"lines": text.split("\n").length,
				...text === content
					? {}
					: { "fixedOnSave": true }
			};
		}

		const saved = await applyAndSave(uri, (document) => [
			{
				"range": new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
				"text": content
			}
		]);

		return {
			"path": relative(uri),
			"created": false,
			"lines": content.split("\n").length,
			...saved
		};
	}));

	serve(hub, "files.delete", async (args) => {
		const { path } = (args ?? {}) as { "path"?: unknown };
		const uri = uriOf(path);
		const at = relative(uri);

		if (at === "" || at === ".git" || at.startsWith(".git/")) {
			throw new Error(`${at === ""
				? "the workspace itself"
				: at} isn't deleted here: the git tools change git's own files`);
		}

		const stat = await vscode.workspace.fs.stat(uri).then((found) => found, () => undefined);

		if (stat === undefined) {
			throw new Error(`there's no ${at} to delete`);
		}

		await vscode.workspace.fs.delete(uri, { "recursive": true, "useTrash": false });

		return { "path": at, "folder": stat.type === vscode.FileType.Directory };
	});

	serve(hub, "files.edit", inTurn(async (args) => {
		const { path, "in": within, "new": replacement, at, lines } = (args ?? {}) as { "path"?: unknown; "in"?: unknown; "new"?: unknown; "at"?: unknown; "lines"?: unknown };
		const uri = uriOf(path);

		if (Array.isArray(lines)) {
			const [from, to] = lines as unknown[];

			if (typeof replacement !== "string" || !Number.isInteger(from) || !Number.isInteger(to) || (from as number) < 1 || (to as number) < (from as number)) {
				throw new TypeError("files.edit takes { path, lines: [from, to], new }: lines from and to (1-based, both in), and what replaces them whole");
			}

			const { text } = await textOf(uri);
			const all = text.split("\n");
			const count = text.endsWith("\n")
				? all.length - 1
				: all.length;

			if ((to as number) > count) {
				throw new Error(`${relative(uri)} has ${String(count)} line${count === 1
					? ""
					: "s"}, not ${String(to)}`);
			}

			const start = all.slice(0, (from as number) - 1).reduce((at, line) => at + line.length + 1, 0);
			const end = Math.min(text.length, all.slice(0, to as number).reduce((at, line) => at + line.length + 1, 0));
			const cut = text.slice(start, end).split("\n");
			const broken = await wouldBreak(uri, text, applied(text, [
				{ "start": start, "end": end, "text": replacement }
			]));

			if (broken !== undefined) {
				throw new Error(`nothing was changed: ${broken}`);
			}

			const saved = await applyAndSave(uri, (document) => [
				{
					"range": new vscode.Range(document.positionAt(start), document.positionAt(end)),
					"text": replacement
				}
			]);

			return {
				"path": relative(uri),
				"replaced": 1,
				"lines": (to as number) - (from as number) + 1,
				"first": cut[0],
				"last": cut.at(cut.at(-1) === ""
					? -2
					: -1),
				...saved
			};
		}

		const { text } = await textOf(uri);
		const changes = await changesFor(uri, text, args as Record<string, unknown>);
		const broken = await wouldBreak(uri, text, applied(text, changes));

		if (broken !== undefined) {
			throw new Error(`nothing was changed: ${broken}`);
		}

		const saved = await applyAndSave(uri, (document) => changes.map((change) => ({
			"range": new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)),
			"text": change.text
		})));

		return {
			"path": relative(uri),
			"replaced": changes.length,
			...saved,
			// (what's there now, where that isn't what was sent)
			...within === undefined && at === undefined && saved.fixedOnSave === undefined
				? {}
				: {
						"diff": shownDiff(relative(uri), text, (await textOf(uri)).text)
					}
		};
	}));

	// Batches that didn't hold, by a name their answer gives: sent again with only what was wrong put right.
	const refused = new Map<string, Record<string, unknown>[]>();
	let refusals = 0;

	function refuse(edits: Record<string, unknown>[], problems: string[]): never {
		refusals += 1;

		const name = `r${String(refusals)}`;

		refused.set(name, edits);
		refused.delete(`r${String(refusals - REFUSED)}`);

		throw new Error(`nothing was changed: ${problems.join("; ")}. The rest hold: send { again: "${name}", edits } with only those, each with its number as \`edit\` (and nothing else, to leave it out)`);
	}

	function putRight(again: unknown, edits: unknown): unknown {
		if (typeof again !== "string" || !Array.isArray(edits)) {
			return edits;
		}

		const earlier = refused.get(again);

		if (earlier === undefined) {
			throw new Error(`there's no refused batch ${again} here any more: send all of its edits`);
		}

		const fixes = new Map((edits as Record<string, unknown>[]).map(({ "edit": number, ...rest }) => [number, rest]));

		for (const number of fixes.keys()) {
			if (earlier[Number(number) - 1] === undefined) {
				throw new Error(`${again} has ${String(earlier.length)} edits: each here takes the number of the one it puts right, as \`edit\``);
			}
		}

		return earlier.map((each, index) => fixes.get(index + 1) ?? each).filter((each) => Object.values(each).some((value) => value !== undefined));
	}

	serve(hub, "files.replace", async (args) => {
		const { again, "edits": given, preview } = (args ?? {}) as { "again"?: unknown; "edits"?: unknown; "preview"?: unknown };
		const edits = putRight(again, given);

		if (!Array.isArray(edits) || edits.length === 0) {
			throw new TypeError("files.replace takes { edits: [{ path, old, new, all?, count? }] }: the exact texts to replace, in which files");
		}

		const texts = new Map<string, string>();
		const planned: { "uri": vscodeApi.Uri; "start": number; "end": number; "text": string; "edit": number }[] = [];
		const problems: string[] = [];

		for (const [index, each] of (edits as Record<string, unknown>[]).entries()) {
			const { path } = each ?? {};

			try {
				if (typeof path !== "string") {
					throw new TypeError("it takes a path");
				}

				const uri = uriOf(path);
				const text = texts.get(uri.toString()) ?? (await textOf(uri)).text;

				texts.set(uri.toString(), text);
				planned.push(...(await changesFor(uri, text, each)).map((change) => ({
					...change,
					"uri": uri,
					"edit": index + 1
				})));
			} catch (error) {
				problems.push(`edit ${String(index + 1)}: ${error instanceof Error
					? error.message
					: String(error)}`);
			}
		}

		planned.sort((left, right) => left.uri.toString().localeCompare(right.uri.toString()) || left.start - right.start);

		for (const [index, each] of planned.entries()) {
			const before = planned[index - 1];

			if (before !== undefined && before.uri.toString() === each.uri.toString() && each.start < before.end) {
				problems.push(`edits ${String(before.edit)} and ${String(each.edit)} overlap in ${relative(each.uri)}`);
			}
		}

		const files = [
			...new Map(planned.map(({ uri }) => [
				uri.toString(),
				uri
			])).values()
		].map(function(uri) {
			const mine = planned.filter((each) => each.uri.toString() === uri.toString());
			const before = texts.get(uri.toString());

			return {
				"uri": uri,
				"edits": [
					...new Set(mine.map((each) => each.edit))
				],
				"before": before,
				"after": applied(before, mine)
			};
		});

		if (problems.length === 0) {
			for (const { uri, before, after, "edits": its } of files) {
				const broken = await wouldBreak(uri, before, after);

				if (broken !== undefined) {
					problems.push(`edit ${its.join(", ")}: ${broken}`);
				}
			}
		}

		if (problems.length > 0) {
			refuse(edits as Record<string, unknown>[], problems);
		}

		if (preview === true) {
			return {
				"preview": true,
				"replaced": planned.length,
				"diff": files.map(({ uri, before, after }) => unifiedDiff(relative(uri), before, after)).join("")
			};
		}

		const edit = new vscode.WorkspaceEdit();
		const documents = new Map<string, vscodeApi.TextDocument>();

		for (const { uri, start, end, text } of planned) {
			const document = documents.get(uri.toString()) ?? await vscode.workspace.openTextDocument(uri);

			documents.set(uri.toString(), document);
			edit.replace(uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), text);
		}

		if (!await vscode.workspace.applyEdit(edit)) {
			throw new Error("VS Code didn't apply the edit: nothing was changed");
		}

		const fixedOnSave: string[] = [];

		for (const document of documents.values()) {
			if (await saveDocument(document, relative(document.uri))) {
				fixedOnSave.push(relative(document.uri));
			}
		}

		return {
			"files": [
				...documents.values()
			].map((document) => ({
				"path": relative(document.uri),
				"replaced": planned.filter(({ uri }) => uri.toString() === document.uri.toString()).length
			})),
			"replaced": planned.length,
			"fixedOnSave": fixedOnSave,
			...fixedOnSave.length === 0
				? {}
				: {
						"diff": (await Promise.all(files.filter(({ uri }) => fixedOnSave.includes(relative(uri))).map(async ({ uri, before }) => shownDiff(relative(uri), before, (await textOf(uri)).text)))).join("")
					}
		};
	});

	// (a package from npm isn't in what VS Code searches: it lists the files there are as the editor opens, and a package's
	// are unpacked as they're first asked for)
	const filesMatching = async (pattern: string, most?: number): Promise<vscodeApi.Uri[]> => {
		const folder = packageFolderOf(pattern);

		if (folder === undefined) {
			// (from the folder the pattern names, if it starts with one: a search of the whole workspace takes half a minute in a big one)
			const [, base, rest] = /^((?:[^*?{}[\]/]+\/)+)(.+)$/u.exec(pattern) ?? [];

			return vscode.workspace.findFiles(base === undefined
				? pattern
				: new vscode.RelativePattern(uriOf(base.slice(0, -1)), rest), excludeFor(pattern), most);
		}

		const selector = {
			"pattern": new vscode.RelativePattern(vscode.Uri.file(ROOT), pattern)
		};
		const found: vscodeApi.Uri[] = [];
		const folders = [
			uriOf(folder)
		];

		for (const uri of folders) {
			for (const [name, type] of await Promise.resolve(vscode.workspace.fs.readDirectory(uri)).catch((): [string, vscodeApi.FileType][] => [])) {
				const each = vscode.Uri.joinPath(uri, name);

				if (type === vscode.FileType.Directory) {
					folders.push(each);
				} else if (vscode.languages.match(selector, { "uri": each, "fileName": each.path, "languageId": "" } as vscodeApi.TextDocument) > 0) {
					found.push(each);
				}
			}
		}

		return found;
	};

	serve(hub, "files.glob", async (args) => {
		const { pattern, limit } = (args ?? {}) as { "pattern"?: unknown; "limit"?: unknown };

		if (typeof pattern !== "string" || pattern === "") {
			throw new TypeError("files.glob takes { pattern }: a glob, e.g. src/**/*.ts");
		}

		const most = typeof limit === "number" && limit > 0
			? limit
			: GLOB_RESULTS;
		const found = await filesMatching(pattern, most + 1);
		const files = found.map(relative).sort();

		return {
			"files": files.slice(0, most),
			"truncated": files.length > most
		};
	});

	const searchableText = async (uri: vscodeApi.Uri): Promise<string | undefined> => {
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);

			if (bytes.byteLength > GREP_BYTES || bytes.includes(0)) {
				return undefined;
			}

			return vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString())?.getText() ?? decoder.decode(bytes);
		} catch {
			return undefined;
		}
	};

	serve(hub, "files.grep", async (args) => {
		const { pattern, glob, ignoreCase, limit } = (args ?? {}) as { "pattern"?: unknown; "glob"?: unknown; "ignoreCase"?: unknown; "limit"?: unknown };

		if (typeof pattern !== "string" || pattern === "") {
			throw new TypeError("files.grep takes { pattern, glob? }: a regular expression, and the files to look in");
		}

		const expression = new RegExp(pattern, ignoreCase === true
			? "iu"
			: "u");
		const named = typeof glob === "string" && glob !== ""
			? glob.replace(/^\/workspace\//u, "").replace(/\/+$/u, "")
			: undefined;
		const folder = named !== undefined && !/[*?{[]/u.test(named) && await Promise.resolve(vscode.workspace.fs.stat(uriOf(named))).then((stat) => stat.type === vscode.FileType.Directory, () => false);
		const include = named === undefined
			? "**/*"
			: folder
				? `${named}/**/*`
				: named;
		const most = typeof limit === "number" && limit > 0
			? limit
			: GREP_RESULTS;
		const matches: { "file": string; "line": number; "text": string }[] = [];
		let total = 0;

		for (const uri of (await filesMatching(include)).sort((left, right) => left.path.localeCompare(right.path))) {
			const text = await searchableText(uri);

			if (text !== undefined) {
				const lines = text.split("\n");

				for (let index = 0; index < lines.length; index += 1) {
					const line = lines[index];

					const at = line.search(expression);

					if (at !== -1) {
						total += 1;

						if (matches.length < most) {
							matches.push({
								"file": relative(uri),
								"line": index + 1,
								"text": line.length > GREP_CHARACTERS
									? shortened(line, at)
									: line
							});
						}
					}
				}
			}
		}

		return { "matches": matches, "total": total };
	});
}
