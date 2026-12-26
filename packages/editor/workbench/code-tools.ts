import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Message } from "../eslint/worker";
import type { ChangeProblems, Problem } from "./change-problems";
import type { OwnExtension } from "./extensions";
import type { GitReader } from "./git-service";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { serve } from "@brianjenkins94/hub";
import { workspaceFile } from "../run";
import { CODE } from "../shared/test-selection";
import { newlyIn } from "./change-problems";
import { saveDocument } from "./workspace-tools";

// (how many places, problems and files an answer has at most)
const PLACES = 500;
const PROBLEMS = 200;
const FILES = 100;

// (how long TypeScript's server has to load a project, and how often it's asked again meanwhile)
const LOADING_MS = 540_000;
const RETRY_MS = 500;
const SETTLE_MS = 500;

// What was found in the files asked about and in those importing them, and what wasn't looked at.
interface Problems { "problems": Problem[]; "errors": number; "warnings": number; "checked": string[]; "unchecked": string[] }

interface Typed { "problems": Omit<Problem, "source">[]; "before"?: Omit<Problem, "source">[]; "importing"?: Record<string, string[]>; "checked": string[]; "unchecked": string[] }

interface Renamed { "edits"?: { "file": string; "changes": { "start": number; "length": number; "text": string }[] }[]; "error"?: string }

export const codeToolsExtension: OwnExtension = {
	"name": "code-tools",
	"contributes": {
		"commands": [
			{
				"command": "editor.code.problems",
				"title": "Check What Changed and What Imports It",
				"category": "Problems"
			},
			{
				"command": "editor.code.made",
				"title": "What the Change Made and Fixed…",
				"category": "Problems"
			}
		]
	}
};

function unique<T>(values: T[]): T[] {
	return [
		...new Set(values)
	];
}

// An agent's language tools (F-117), each what a person does with VS Code's own: Find All References, Rename Symbol, a
// move in the Explorer, and Problems, for files nobody has open.
export function installCodeTools(vscode: typeof vscodeApi, hub: Hub, git: GitReader, lint: ((file: string, text: string) => Promise<Message[]>) | undefined, parent: Logger): void {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace";
	const relative = (path: string): string => (path.startsWith(root + "/")
		? path.slice(root.length + 1)
		: path);

	async function server<Body>(command: string, args: unknown): Promise<Body> {
		const until = Date.now() + LOADING_MS;

		for (;;) {
			try {
				const answer = await vscode.commands.executeCommand<{ "body"?: Body & { "error"?: string } } | undefined>("typescript.tsserverRequest", command, args);

				if (answer?.body !== undefined && answer.body.error === undefined) {
					return answer.body;
				}

				// (the plugin answers its own failures: asked again, it'd fail again)
				if (answer?.body?.error !== undefined || Date.now() > until) {
					throw new Error(`TypeScript's server couldn't answer ${command}: ${answer?.body?.error ?? "it gave nothing"}.`);
				}
			} catch (error) {
				// (one that throws doesn't know the request yet: the plugin that answers it loads after the project does)
				if (Date.now() > until || failureText(error).includes("couldn't answer")) {
					throw error;
				}
			}

			await new Promise(function(resolve) {
				setTimeout(resolve, RETRY_MS);
			});
		}
	}

	// (read, not opened: a file opened is linted, and a name used in twenty is twenty of them)
	const textOf = async (uri: vscodeApi.Uri): Promise<string> => vscode.workspace.textDocuments.find((document) => document.uri.path === uri.path)?.getText() ?? new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));

	// (files made or deleted since the server last listed its folders, which it isn't told of)
	const watcher = vscode.workspace.createFileSystemWatcher("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}", false, true, false);
	const untold = new Set<string>();
	let telling = Promise.resolve();
	let settled: ReturnType<typeof setTimeout> | undefined;

	async function tell(): Promise<void> {
		telling = telling.catch(() => undefined).then(async function() {
			const paths = [...untold];

			if (paths.length > 0) {
				untold.clear();

				try {
					await server("_history.files", { "paths": paths });
				} catch (error) {
					paths.forEach((path) => untold.add(path));

					throw error;
				}
			}
		});

		return telling;
	}

	function changed(uri: vscodeApi.Uri): void {
		if (uri.path.includes("/node_modules/") || uri.path.includes("/.silo/")) {
			return;
		}

		untold.add(uri.path);
		clearTimeout(settled);

		// (an open file's import of it is right again without anyone asking)
		settled = setTimeout(function() {
			if (vscode.workspace.textDocuments.some((document) => CODE.test(document.uri.path))) {
				void tell().catch(() => undefined);
			}
		}, SETTLE_MS);
	}

	watcher.onDidCreate(changed);
	watcher.onDidDelete(changed);
	// (a folder's move is told as the folder's, which the watcher's pattern leaves out)
	vscode.workspace.onDidRenameFiles(({ files }) => {
		for (const { oldUri, newUri } of files) {
			changed(oldUri);
			changed(newUri);
		}
	});

	// Whether a tsconfig.json covers the file: the project TypeScript's server has to have loaded to know who uses it.
	async function configured(uri: vscodeApi.Uri): Promise<boolean> {
		for (let folder = vscode.Uri.joinPath(uri, ".."); folder.path === root || folder.path.startsWith(root + "/"); folder = vscode.Uri.joinPath(folder, "..")) {
			if (await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, "tsconfig.json")).then(() => true, () => false)) {
				return true;
			}
		}

		return false;
	}

	// The file open to TypeScript's server, which answers about no other, once its project is loaded. Until then, VS Code
	// answers from the file alone, and says nothing of it: a name used in 12 places is used in 2, and renamed in those (F-117).
	async function held(uri: vscodeApi.Uri): Promise<vscodeApi.TextDocument> {
		const document = await vscode.workspace.openTextDocument(uri);
		const until = Date.now() + LOADING_MS;
		const wanted = await configured(uri);

		await tell();

		while (!(await server<{ "projects": { "configured": boolean }[] }>("_history.held", { "path": uri.path })).projects.some((project) => project.configured || !wanted)) {
			if (Date.now() > until) {
				throw new Error(`TypeScript hasn't loaded the project holding ${relative(uri.path)}, so what uses it isn't known yet.`);
			}

			await new Promise(function(resolve) {
				setTimeout(resolve, RETRY_MS);
			});
		}

		return document;
	}

	// A code file in or above a folder one was in, whose project is likely the one that had it.
	async function beside(within: vscodeApi.Uri): Promise<vscodeApi.Uri | undefined> {
		for (let folder = within; folder.path === root || folder.path.startsWith(root + "/"); folder = vscode.Uri.joinPath(folder, "..")) {
			const [found] = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"), "**/node_modules/**", 1);

			if (found !== undefined) {
				return found;
			}
		}

		return undefined;
	}

	async function at(args: unknown): Promise<{ "document": vscodeApi.TextDocument; "position": vscodeApi.Position; "name": string }> {
		const { path, line, name } = (args ?? {}) as { "path"?: unknown; "line"?: unknown; "name"?: unknown };

		if (typeof path !== "string" || typeof line !== "number" || typeof name !== "string" || name === "") {
			throw new TypeError("A place is { path, line, name }: the file, a line of it from 1, and the name on it.");
		}

		const document = await held(await workspaceFile(vscode, path));

		if (line < 1 || line > document.lineCount) {
			throw new Error(`${path} has ${String(document.lineCount)} lines, not ${String(line)}.`);
		}

		const { text } = document.lineAt(line - 1);
		const column = new RegExp(`(?<![\\w$])${RegExp.escape(name)}(?![\\w$])`, "u").exec(text)?.index;

		if (column === undefined) {
			throw new Error(`${path}:${String(line)} has no ${name}: ${text.trim()}`);
		}

		return {
			"document": document,
			"position": new vscode.Position(line - 1, column),
			"name": name
		};
	}

	async function save(uris: vscodeApi.Uri[]): Promise<{ "files": string[]; "fixedOnSave": string[] }> {
		const files = unique(uris.map((uri) => uri.path));
		const fixedOnSave: string[] = [];

		for (const path of files) {
			if (await saveDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path)), relative(path))) {
				fixedOnSave.push(relative(path));
			}
		}

		return {
			"files": files.map(relative),
			"fixedOnSave": fixedOnSave
		};
	}

	// What a move changes in the files importing what moved, and in its own imports: worked out before it's made, for a
	// person's in the Explorer and an agent's alike.
	async function followed(from: vscodeApi.Uri, to: vscodeApi.Uri): Promise<vscodeApi.WorkspaceEdit> {
		using span = parent.span("editor.workbench.code-tools.move", { "path": from.path });
		const edit = new vscode.WorkspaceEdit();
		const [first] = CODE.test(from.path)
			? [from]
			: await vscode.workspace.findFiles(new vscode.RelativePattern(from, "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"), "**/node_modules/**", 1);

		if (first === undefined) {
			return edit;
		}

		await held(first);

		for (const { file, changes } of (await server<Renamed>("_history.fileRename", { "from": from.path, "to": to.path })).edits ?? []) {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));

			for (const { start, length, text } of changes) {
				edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(start + length)), text);
			}
		}

		span.end({ "files": edit.size });

		return edit;
	}

	// (an agent's own moves, which change their imports themselves)
	const moving = new Set<string>();

	// A person's move in the Explorer: VS Code asks them whether to change the imports with it.
	vscode.workspace.onWillRenameFiles(function(event) {
		event.waitUntil(Promise.all(event.files.filter(({ oldUri }) => !moving.has(oldUri.path)).map(async ({ oldUri, newUri }) => followed(oldUri, newUri))).then(function(edits) {
			const whole = new vscode.WorkspaceEdit();

			for (const [uri, changes] of edits.flatMap((edit) => edit.entries())) {
				whole.set(uri, [
					...whole.get(uri),
					...changes
				]);
			}

			return whole;
		}));
	});

	serve(hub, "code.references", async function(args) {
		const { document, position, name } = await at(args);
		const found = await vscode.commands.executeCommand<vscodeApi.Location[] | undefined>("vscode.executeReferenceProvider", document.uri, position) ?? [];

		return {
			"name": name,
			"places": await Promise.all(found.slice(0, PLACES).map(async ({ uri, "range": { start } }) => ({
				"file": relative(uri.path),
				"line": start.line + 1,
				"text": (await textOf(uri)).split("\n")[start.line].trim().slice(0, 200)
			}))),
			"total": found.length
		};
	});

	serve(hub, "code.rename", async function(args) {
		const { to } = (args ?? {}) as { "to"?: unknown };

		if (typeof to !== "string" || to === "") {
			throw new TypeError("code.rename takes { path, line, name, to }: a place, and the new name.");
		}

		const { document, position, name } = await at(args);
		const edit = await vscode.commands.executeCommand<vscodeApi.WorkspaceEdit | undefined>("vscode.executeDocumentRenameProvider", document.uri, position, to);

		if (edit === undefined || edit.size === 0) {
			throw new Error(`TypeScript has no rename of ${name} there.`);
		}

		if (!await vscode.workspace.applyEdit(edit)) {
			throw new Error("VS Code didn't make the rename.");
		}

		return {
			"renamed": name,
			"to": to,
			"changes": edit.entries().reduce((total, [, changes]) => total + changes.length, 0),
			...await save(edit.entries().map(([uri]) => uri))
		};
	});

	serve(hub, "code.move", async function(args) {
		const { from, to } = (args ?? {}) as { "from"?: unknown; "to"?: unknown };

		if (typeof from !== "string" || typeof to !== "string") {
			throw new TypeError("code.move takes { from, to }: a file or folder, and where it goes.");
		}

		const source = await workspaceFile(vscode, from);
		const target = vscode.Uri.joinPath(vscode.Uri.file(root), relative(to));

		if (!target.path.startsWith(root + "/")) {
			throw new Error(`${to} is outside the workspace.`);
		}

		if (await vscode.workspace.fs.stat(target).then(() => true, () => false)) {
			throw new Error(`There's already a ${to}.`);
		}

		const edit = await followed(source, target);
		const changed = edit.entries().map(([uri]) => (uri.path === source.path || uri.path.startsWith(source.path + "/")
			? vscode.Uri.file(target.path + uri.path.slice(source.path.length))
			: uri));

		edit.renameFile(source, target);
		moving.add(source.path);

		try {
			if (!await vscode.workspace.applyEdit(edit)) {
				throw new Error("VS Code didn't make the move.");
			}
		} finally {
			moving.delete(source.path);
		}

		return {
			"moved": relative(source.path),
			"to": relative(target.path),
			...await save(changed)
		};
	});

	const linted = async (path: string, text: string, worth: (message: Message) => boolean = () => true): Promise<Problem[]> => (await lint?.(path, text) ?? []).filter(worth).map((each): Problem => ({
		"file": relative(path),
		"line": each.line,
		"column": each.column,
		"source": "eslint",
		"code": each.ruleId,
		"severity": each.severity === 2
			? "error"
			: "warning",
		"message": each.message
	}));

	const typed = (problems: Typed["problems"]): Problem[] => problems.map((each): Problem => ({
		...each,
		"file": relative(each.file),
		"source": "ts"
	}));

	// The projects holding files that are there and those that were, loaded.
	async function loaded(files: string[], gone: string[]): Promise<void> {
		const near = await Promise.all(unique(gone.map((path) => path.slice(0, path.lastIndexOf("/")))).map(async (folder) => beside(vscode.Uri.file(folder))));

		for (const uri of [
			...files.slice(0, 1).map((path) => vscode.Uri.file(path)),
			...near.filter((each) => each !== undefined)
		]) {
			await held(uri);
		}
	}

	// (the errors, and the warnings only when asked for: this repository's files have enough to hide a change's one error)
	async function problemsOf({ paths, "warnings": wanted = false }: { "paths"?: string[]; "warnings"?: boolean } = {}): Promise<Problems> {
		using span = parent.span("editor.workbench.code-tools.problems");
		const isThere = async (path: string): Promise<boolean> => vscode.workspace.fs.stat(vscode.Uri.joinPath(vscode.Uri.file(root), path)).then(() => true, () => false);
		// (all of it: git's quick answer hasn't heard of what changed a moment ago)
		const changes = paths === undefined || (await Promise.all(paths.map(isThere))).includes(false)
			? (await git.status({ "whole": true })).files
			: [];
		const deleted = new Set(changes.filter((change) => change.status === "D").map((change) => change.path));
		const named = (paths ?? changes.map((change) => change.path)).filter((path) => CODE.test(path));
		const files = await Promise.all(named.filter((path) => !deleted.has(path)).map(async (path) => (await workspaceFile(vscode, path)).path));
		const gone = named.filter((path) => deleted.has(path)).map((path) => `${root}/${path}`);

		await loaded(files, gone);

		if (files.length === 0 && gone.length === 0) {
			return {
				"problems": [],
				"errors": 0,
				"warnings": 0,
				"checked": [],
				"unchecked": []
			};
		}

		// (what a change breaks for ESLint is in the file changed, so its importers are TypeScript's alone)
		const [{ "problems": types, checked, unchecked }, ...styles] = await Promise.all([
			server<Typed>("_history.problems", { "paths": files, "gone": gone, "limit": FILES }),
			...files.slice(0, FILES).map(async (file) => linted(file, await textOf(vscode.Uri.file(file))))
		]);
		const problems = [
			...typed(types),
			...styles.flat()
		];

		const errors = problems.filter((problem) => problem.severity === "error");
		const warnings = problems.filter((problem) => problem.severity !== "error");

		span.end({ "files": checked.length, "errors": errors.length, "warnings": warnings.length });

		return {
			"problems": [
				...errors,
				...wanted
					? warnings
					: []
			].slice(0, PROBLEMS),
			"errors": errors.length,
			"warnings": warnings.length,
			"checked": checked.map(relative),
			"unchecked": unchecked.map(relative)
		};
	}

	// (what ESLint finds in a file as it was committed, kept until another commit changes it)
	const committed = new Map<string, { "text": string; "problems": Promise<Problem[]> }>();

	async function lintedBefore(path: string, text: string, worth: (message: Message) => boolean): Promise<Problem[]> {
		const kept = committed.get(path);

		if (kept?.text === text) {
			return kept.problems;
		}

		const problems = linted(path, text, worth);

		committed.set(path, { "text": text, "problems": problems });
		problems.catch(() => committed.delete(path));

		return problems;
	}

	// What the change since the last commit made and fixed: what's found now in the files changed and those importing them,
	// beside what would be had the change not been made.
	async function madeBy(): Promise<ChangeProblems> {
		using span = parent.span("editor.workbench.code-tools.made");
		const changes = (await git.status({ "whole": true })).files.filter((change) => CODE.test(change.path));
		const pathOf = (change: { "path": string }): string => `${root}/${change.path}`;
		const gone = changes.filter((change) => change.status === "D").map(pathOf);
		const files = changes.filter((change) => change.status !== "D").map(pathOf);

		if (changes.length === 0) {
			return { "made": [], "fixed": [], "unchecked": [] };
		}

		const texts = Object.fromEntries(await Promise.all(changes.map(async (change) => [
			pathOf(change),
			change.status === "A"
				? ""
				: (await git.file(change.path)).head
		] as const)));

		await loaded(files, gone);

		// (what ESLint can fix is fixed as the file's saved)
		const staying = (message: Message): boolean => message.fixable !== true;
		const [types, ...styles] = await Promise.all([
			server<Typed>("_history.problems", {
				"paths": files,
				"gone": gone,
				"limit": FILES,
				"texts": texts
			}),
			...files.slice(0, FILES).map(async (file) => ({
				"now": await linted(file, await textOf(vscode.Uri.file(file)), staying),
				"before": await lintedBefore(file, texts[file], staying)
			}))
		]);
		const now = [
			...typed(types.problems),
			...styles.flatMap((style) => style.now)
		];
		const before = [
			...typed(types.before ?? []),
			...styles.flatMap((style) => style.before)
		];
		const downTo = (problem: Problem): Problem & { "by": string[] } => ({ ...problem, "by": types.importing?.[`${root}/${problem.file}`]?.map(relative) ?? [problem.file] });
		const made = newlyIn(now, before).map(downTo);
		const fixed = newlyIn(before, now).map(downTo);

		span.end({ "files": changes.length, "made": made.length, "fixed": fixed.length });

		return {
			"made": made.slice(0, PROBLEMS),
			"fixed": fixed.slice(0, PROBLEMS),
			"unchecked": types.unchecked.map(relative)
		};
	}

	serve(hub, "code.made", madeBy);

	serve(hub, "code.problems", async function(args) {
		const { paths, warnings } = (args ?? {}) as { "paths"?: unknown; "warnings"?: unknown };

		if (paths !== undefined && (!Array.isArray(paths) || paths.some((path) => typeof path !== "string"))) {
			throw new TypeError("code.problems takes { paths?, warnings? }: code files, from the workspace's root; without, the ones changed.");
		}

		return problemsOf({ "paths": paths as string[] | undefined, "warnings": warnings === true });
	});

	// What the command found in files nobody has open: a file opened says its own.
	const shown = vscode.languages.createDiagnosticCollection("changed");

	vscode.workspace.onDidOpenTextDocument(function(document) {
		shown.delete(document.uri);
	});

	vscode.commands.registerCommand("editor.code.problems", async function() {
		try {
			const { problems, errors, warnings, checked, unchecked } = await vscode.window.withProgress({
				"location": vscode.ProgressLocation.Notification,
				"title": "Checking what changed, and what imports it"
			}, async () => problemsOf({ "warnings": true }));

			shown.clear();

			for (const [file, found] of Map.groupBy(problems, (problem) => problem.file)) {
				const uri = vscode.Uri.joinPath(vscode.Uri.file(root), file);

				if (!vscode.workspace.textDocuments.some((document) => document.uri.path === uri.path)) {
					shown.set(uri, found.map(function(problem) {
						const diagnostic = new vscode.Diagnostic(new vscode.Range(problem.line - 1, problem.column - 1, problem.line - 1, problem.column - 1), problem.message, problem.severity === "error"
							? vscode.DiagnosticSeverity.Error
							: vscode.DiagnosticSeverity.Warning);

						diagnostic.source = problem.source;
						diagnostic.code = problem.code ?? undefined;

						return diagnostic;
					}));
				}
			}

			await vscode.commands.executeCommand("workbench.actions.view.problems");
			void vscode.window.showInformationMessage(`${String(errors)} errors and ${String(warnings)} warnings in the ${String(checked.length)} files changed or importing them.${unchecked.length === 0
				? ""
				: ` ${String(unchecked.length)} more weren't checked.`}`);
		} catch (error) {
			void vscode.window.showErrorMessage(failureText(error));
		}
	});

	const listed = (problems: ChangeProblems["made"], icon: (problem: Problem) => string): (vscodeApi.QuickPickItem & { "problem": Problem })[] => problems.map((problem) => ({
		"label": `$(${icon(problem)}) ${problem.message}`,
		"description": `${problem.file}:${String(problem.line)}`,
		"detail": problem.by.includes(problem.file)
			? undefined
			: `by ${problem.by.join(", ")}`,
		"problem": problem
	}));

	vscode.commands.registerCommand("editor.code.made", async function() {
		try {
			const { made, fixed, unchecked } = await vscode.window.withProgress({
				"location": vscode.ProgressLocation.Notification,
				"title": "Comparing what's changed with the last commit"
			}, madeBy);
			const summary = `${String(made.length)} made, ${String(fixed.length)} fixed since the last commit${unchecked.length === 0
				? ""
				: `; ${String(unchecked.length)} files weren't checked`}`;

			if (made.length + fixed.length === 0) {
				void vscode.window.showInformationMessage(`Problems: ${summary}.`);

				return;
			}

			const picked = await vscode.window.showQuickPick([
				...listed(made, (problem) => (problem.severity === "error"
					? "error"
					: "warning")),
				...listed(fixed, () => "check")
			], { "title": `Problems: ${summary}`, "matchOnDescription": true });

			if (picked !== undefined) {
				const at = new vscode.Position(picked.problem.line - 1, picked.problem.column - 1);

				await vscode.window.showTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), picked.problem.file), { "selection": new vscode.Range(at, at) });
			}
		} catch (error) {
			void vscode.window.showErrorMessage(failureText(error));
		}
	});
}
