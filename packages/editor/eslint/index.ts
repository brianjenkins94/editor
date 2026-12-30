import type { RpcClient } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Lends } from "../shared/lent";
import type { OwnExtension } from "../workbench/extensions";
import type { Begun, Joins, Leaves, Linting, Message, Said } from "./worker";
import { watchWorker } from "@brianjenkins94/editor-api/failures";
import { log } from "@brianjenkins94/util/logger";
import { fetchFor, sharedStores } from "../npm/stores";
import { syncVersions } from "../npm/versions";
import { ESLINT } from "../shared/lent";
import { loading } from "../workbench/programs/doing";
import { OWN, rootOf } from "./roots";

const LANGUAGES = new Set([
	"javascript",
	"javascriptreact",
	"typescript",
	"typescriptreact"
]);

// (a file being typed in is linted once it's left alone this long)
const SETTLE_MS = 300;
// How long a save waits for ESLint's fix: one takes 50 ms to 900 ms once ESLint is loaded.
const FIX_WAIT_MS = 2000;

// ESLint here is the vscode-eslint extension, by its id, so a workspace's settings that name it as the formatter, as
// lib's .vscode/settings.json does, have one.
export const eslintExtension: OwnExtension = {
	"name": "vscode-eslint",
	"publisher": "dbaeumer",
	"contributes": {}
};

// What a lint found, and the fixed text when it was asked to fix and fixed any.
interface Linted { "messages": Message[]; "output"?: string }

// A file nobody has open: what ESLint finds in it, and its text with what can be fixed fixed, as saving it would.
export interface Eslint {
	"lint": (file: string, text: string) => Promise<Message[]>;
	"fix": (file: string, text: string) => Promise<string>;
	// (its worker, for an editor opened in this one's page, with that one's workspace: shared/lent.ts)
	"lends": Lends;
}

// One workspace's, of those the worker holds. (`loaded` once ESLint has answered: until then, it's loading the
// workspace's config and plugins)
interface Linter { "lint": (file: string, text: string, changed: string[], fix?: boolean) => Promise<Linted>; "loaded": () => boolean }

interface Started { "worker": Worker; "ask": (linting: Omit<Linting, "id">) => Promise<Linted>; "failed": (error: Error) => void }

// (`workspace`: none where it's the lender's own)
interface Lent { "workspace"?: SharedArrayBuffer; "file": string; "text": string; "changed": string[]; "fix": boolean }

// ESLint's worker, started as a file is first linted, once the workspace's packages are pinned: ESLint and its config's
// plugins are fetched as the worker first requires them (F-48). One that failed is let go, so the next lint starts
// another, as a package.json that now asks for eslint is pinned.
function starter(buffer: SharedArrayBuffer, vscode: typeof vscodeApi): () => Started {
	let started: Started | undefined;

	return function() {
		if (started !== undefined) {
			return started;
		}

		const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module", "name": "eslint" });
		const pending = new Map<number, { "resolve": (linted: Linted) => void; "reject": (error: Error) => void }>();
		const { store, disk, tmp } = sharedStores();
		const synced = new SharedArrayBuffer(4);
		let next = 0;

		void syncVersions(vscode).finally(function() {
			Atomics.store(new Int32Array(synced), 0, 1);
			Atomics.notify(new Int32Array(synced), 0);
		});

		function failed(error: Error): void {
			if (started?.worker === worker) {
				started = undefined;
			}

			worker.terminate();

			for (const call of pending.values()) {
				call.reject(error);
			}

			pending.clear();
		}

		watchWorker(worker, "eslint-worker", function(message) {
			failed(new Error("ESLint's worker failed: " + message));
		});
		worker.addEventListener("message", function(event: MessageEvent) {
			const said = event.data as Said;

			if ("fetch" in said) {
				fetchFor(said);

				return;
			}

			const call = pending.get(said.id);

			pending.delete(said.id);

			if ("error" in said) {
				call?.reject(new Error(said.error));
			} else {
				call?.resolve({ "messages": said.messages, "output": said.output });
			}
		});
		worker.postMessage({
			"buffer": buffer,
			"store": store,
			"disk": disk,
			"tmp": tmp,
			"synced": synced
		} satisfies Begun);

		started = {
			"worker": worker,
			"failed": failed,
			"ask": async function(linting) {
				next += 1;

				const id = next;
				const { promise, resolve, reject } = Promise.withResolvers<Linted>();

				pending.set(id, { "resolve": resolve, "reject": reject });
				worker.postMessage({ "id": id, ...linting } satisfies Linting);

				return promise;
			}
		};

		return started;
	};
}

// This editor's own workspace, which the worker starts with.
function ownLinter(start: () => Started): Linter {
	let loadedIn: Started | undefined;

	return {
		"loaded": () => loadedIn !== undefined && loadedIn === start(),
		"lint": async function(file, text, changed, fix = false) {
			const started = start();

			try {
				const linted = await started.ask({ "root": OWN, "file": file, "text": text, "changed": changed, "fix": fix });

				loadedIn = started;

				return linted;
			} catch (error) {
				// (ESLint that couldn't load is loaded again for the next file)
				started.failed(error as Error);

				throw error;
			}
		}
	};
}

// A workspace of an editor opened in this one's page, which the worker holds beside its own, at a root of its own: a new
// one each time it joins, as what ESLint read of the last is kept by its path. One that fails leaves, and joins again for
// the next file, so its config that throws stops nobody else's lint.
let joined = 0;

function joinedLinter(start: () => Started, buffer: SharedArrayBuffer): Pick<Linter, "lint"> & { "leave": () => void } {
	let at: { "root": string; "in": Started } | undefined;

	function leave(): void {
		at?.in.worker.postMessage({ "leaves": at.root } satisfies Leaves);
		at = undefined;
	}

	return {
		"leave": leave,
		"lint": async function(file, text, changed, fix = false) {
			const started = start();

			if (at?.in !== started) {
				joined += 1;
				at = { "root": rootOf(joined), "in": started };
				started.worker.postMessage({ "joins": at.root, "workspace": buffer } satisfies Joins);
			}

			const { root } = at;

			try {
				return await started.ask({ "root": root, "file": file, "text": text, "changed": changed, "fix": fix });
			} catch (error) {
				if (at?.root === root) {
					leave();
				}

				throw error;
			}
		}
	};
}

// This editor's workspace, linted by the worker of the page's own editor, once its packages are pinned.
function borrowedLinter(rpc: RpcClient, buffer: SharedArrayBuffer | undefined, vscode: typeof vscodeApi): Linter {
	let pinned: Promise<unknown> | undefined;
	let loaded = false;

	return {
		"loaded": () => loaded,
		"lint": async function(file, text, changed, fix = false) {
			await (pinned ??= syncVersions(vscode).catch(() => undefined));

			const linted = await rpc.request(ESLINT, { "workspace": buffer, "file": file, "text": text, "changed": changed, "fix": fix } satisfies Lent, { "timeoutMs": Infinity }) as Linted;

			loaded = true;

			return linted;
		}
	};
}

function diagnosticOf(vscode: typeof vscodeApi, message: Message): vscodeApi.Diagnostic {
	const start = new vscode.Position(Math.max(message.line - 1, 0), Math.max(message.column - 1, 0));
	const end = message.endLine === undefined || message.endColumn === undefined
		? start
		: new vscode.Position(message.endLine - 1, message.endColumn - 1);
	const diagnostic = new vscode.Diagnostic(new vscode.Range(start, end), message.message, message.severity === 2
		? vscode.DiagnosticSeverity.Error
		: vscode.DiagnosticSeverity.Warning);

	diagnostic.source = "eslint";

	if (message.ruleId !== null) {
		diagnostic.code = message.ruleId;
	}

	return diagnostic;
}

// ESLint lints each JavaScript or TypeScript file of the workspace as it's opened and as it's typed in, and what it
// finds is in Problems (F-114). It runs in a worker of its own, which keeps ESLint and its config loaded, so only the
// first file waits on them (D-48). What it gives lints a file nobody has open, for whoever waits on what it finds (F-117),
// and fixes one as it's made (F-39).
// (`borrowed`: the page's own editor's, for one opened in it, and `same` where it's on that one's files)
export function installEslint(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, borrowed: Promise<RpcClient | undefined>, same: boolean, parent: Logger = log): Eslint | undefined {
	if (buffer === undefined) {
		return undefined;
	}

	const problems = vscode.languages.createDiagnosticCollection("eslint");
	const start = starter(buffer, vscode);
	const linterHere = borrowed.then((rpc) => (rpc === undefined
		? ownLinter(start)
		: borrowedLinter(rpc, same
				? undefined
				: buffer, vscode)));
	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	// (the files changed since the last lint, for the rules that read other files' types)
	const changed = new Set<string>();

	const changes = (): string[] => {
		const each = [...changed];

		changed.clear();

		return each;
	};

	async function lint(document: vscodeApi.TextDocument): Promise<void> {
		if (!LANGUAGES.has(document.languageId) || vscode.workspace.getWorkspaceFolder(document.uri) === undefined) {
			return;
		}

		using span = parent.span("editor.eslint.lint", { "path": document.uri.path });
		const { version } = document;

		try {
			const linter = await linterHere;
			const linting = linter.lint(document.uri.path, document.getText(), changes());

			if (!linter.loaded()) {
				loading("Loading ESLint", linting);
			}

			const { messages } = await linting;

			span.end({ "count": messages.length });

			if (!document.isClosed && document.version === version) {
				problems.set(document.uri, messages.map((message) => diagnosticOf(vscode, message)));
			}
		} catch (error) {
			span.error("ESLint couldn't lint the file", { "error": (error as Error).message });
		}
	}

	function settle(document: vscodeApi.TextDocument, ms: number): void {
		const key = document.uri.toString();

		clearTimeout(timers.get(key));
		timers.set(key, setTimeout(function() {
			timers.delete(key);
			void lint(document);
		}, ms));
	}

	for (const document of vscode.workspace.textDocuments) {
		settle(document, 0);
	}

	vscode.workspace.onDidOpenTextDocument(function(document) {
		settle(document, 0);
	});
	vscode.workspace.onDidChangeTextDocument(function(event) {
		if (event.contentChanges.length > 0) {
			settle(event.document, SETTLE_MS);
		}
	});
	vscode.workspace.onDidCloseTextDocument(function(document) {
		clearTimeout(timers.get(document.uri.toString()));
		timers.delete(document.uri.toString());
		problems.delete(document.uri);
	});

	// A file changed on the disk, by git, a program or a save, may change what's found in the ones on screen.
	const watcher = vscode.workspace.createFileSystemWatcher("**/{*.ts,*.tsx,*.mts,*.cts,*.js,*.jsx,*.mjs,*.cjs,tsconfig*.json}");

	function heard(uri: vscodeApi.Uri): void {
		changed.add(uri.path);

		for (const { document } of vscode.window.visibleTextEditors) {
			if (document.uri.path !== uri.path) {
				settle(document, SETTLE_MS);
			}
		}
	}

	watcher.onDidCreate(heard);
	watcher.onDidDelete(heard);
	watcher.onDidChange(heard);

	// The text with what ESLint can fix in it fixed: undefined when there's nothing to, or it'd take too long.
	async function fixedText(path: string, text: string, as: string): Promise<string | undefined> {
		using span = parent.span("editor.eslint.fix", { "path": path, "as": as });
		const linter = await linterHere;

		// A save while ESLint loads, 63 s for this repository on a fresh page, is made as the file is, at once: one kept
		// waiting even a moment spans the extensions that register their code actions as a page starts, and VS Code drops a
		// save whose code actions' providers changed while it asked them.
		if (!linter.loaded()) {
			span.end({ "fixed": false, "loading": true });

			return undefined;
		}

		// (and one whose fix takes longer than one does once ESLint is loaded is made as the file is too)
		const fixing = linter.lint(path, text, changes(), true);

		// (one that fails after the save went on fails unseen, as the next lint loads ESLint again)
		fixing.catch(() => undefined);

		const { output, waited } = await Promise.race<{ "output"?: string; "waited"?: true }>([
			fixing,
			new Promise(function(resolve) {
				setTimeout(function() {
					resolve({ "waited": true });
				}, FIX_WAIT_MS);
			})
		]);

		span.end({ "fixed": output !== undefined, "waited": waited === true });

		return output;
	}

	// The edit that fixes what ESLint can fix in the document: none when there's nothing to.
	async function fixed(document: vscodeApi.TextDocument, as: string): Promise<vscodeApi.TextEdit[]> {
		if (vscode.workspace.getWorkspaceFolder(document.uri) === undefined) {
			return [];
		}

		const { version } = document;
		const output = await fixedText(document.uri.path, document.getText(), as);

		// (an edit made while ESLint fixed the text it was given would be lost under the whole new text)
		return output === undefined || document.version !== version
			? []
			: [
					vscode.TextEdit.replace(new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), output)
				];
	}

	const selector = [...LANGUAGES].map((language) => ({ "language": language }));

	// (each document being saved, by its fixes having been asked for, until it's written)
	const saving = new Set<vscodeApi.TextDocument>();

	vscode.workspace.onDidSaveTextDocument(function(document) {
		saving.delete(document);
	});

	// WORKAROUND: VS Code drops a save, and says nothing, when it gives up its fixes, as any extension registers or lets go
	// of a code action provider, or its formatting, as the cursor moves or another file is opened over it: what was fixed by
	// then is left unsaved. It's saved again, once VS Code is done with the one it dropped.
	function saveAgain(document: vscodeApi.TextDocument): void {
		setTimeout(function() {
			if (document.isDirty) {
				parent.info("saved again, as VS Code dropped the save", { "path": document.uri.path });
				void document.save();
			}
		}, 0);
	}

	// What ESLint can fix, fixed as the file is saved: settings-defaults.jsonc asks for source.fixAll.eslint on save, as
	// the vscode-eslint extension has it. Only when asked for by that kind, so a light bulb doesn't lint the file again.
	const fixAll = vscode.CodeActionKind.SourceFixAll.append("eslint");

	vscode.languages.registerCodeActionsProvider(selector, {
		"provideCodeActions": async function(document, _range, context, token) {
			if (context.only?.contains(fixAll) !== true) {
				return [];
			}

			// (only what a save asked for: Fix All, run by a person, is invoked)
			const onSave = context.triggerKind === vscode.CodeActionTriggerKind.Automatic;

			if (onSave) {
				saving.add(document);
			}

			const edits = await fixed(document, "fixAll");

			if (onSave && token.isCancellationRequested) {
				saveAgain(document);
			}

			if (edits.length === 0) {
				return [];
			}

			const action = new vscode.CodeAction("Fix all ESLint problems", fixAll);

			action.edit = new vscode.WorkspaceEdit();
			action.edit.set(document.uri, edits);

			return [action];
		}
	}, {
		"providedCodeActionKinds": [fixAll]
	});

	// Formatting is fixing, as vscode-eslint's formatter is: a workspace's settings that make it the formatter, with
	// formatOnSave, have the same fixes the fix-all makes.
	vscode.languages.registerDocumentFormattingEditProvider(selector, {
		"provideDocumentFormattingEdits": async function(document, _options, token) {
			const edits = await fixed(document, "format");

			// (not one a person ran, which saves nothing)
			if (token.isCancellationRequested && saving.has(document)) {
				saveAgain(document);
			}

			return edits;
		}
	});

	// (by the editor each is of)
	const joinedLinters = new WeakMap<AbortSignal, ReturnType<typeof joinedLinter>>();

	return {
		"lends": async function(asked, gone) {
			const { workspace, file, text, changed: theirs, fix } = asked as Lent;

			if (workspace === undefined) {
				return (await linterHere).lint(file, text, theirs, fix);
			}

			if (!joinedLinters.has(gone)) {
				const linter = joinedLinter(start, workspace);

				joinedLinters.set(gone, linter);
				gone.addEventListener("abort", linter.leave);
			}

			return joinedLinters.get(gone).lint(file, text, theirs, fix);
		},
		"lint": async (file, text) => (await (await linterHere).lint(file, text, changes())).messages,
		"fix": async (file, text) => await fixedText(file, text, "made") ?? text
	};
}
