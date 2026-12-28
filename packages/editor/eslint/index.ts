import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "../workbench/extensions";
import type { Begun, Linting, Message, Said } from "./worker";
import { watchWorker } from "@brianjenkins94/editor-api/failures";
import { log } from "@brianjenkins94/util/logger";
import { fetchFor, sharedStores } from "../npm/stores";
import { syncVersions } from "../npm/versions";
import { loading } from "../workbench/programs/doing";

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
export interface Eslint { "lint": (file: string, text: string) => Promise<Message[]>; "fix": (file: string, text: string) => Promise<string> }

// (`loaded` once ESLint has answered: until then, it's loading the workspace's config and plugins)
interface Linter { "worker": Worker; "lint": (file: string, text: string, fix?: boolean) => Promise<Linted>; "loaded": () => boolean }

// ESLint's worker, started as a file is first linted, once the workspace's packages are pinned: ESLint and its config's
// plugins are fetched as the worker first requires them (F-48). One that failed is let go, so the next lint starts
// another, as a package.json that now asks for eslint is pinned.
function starter(buffer: SharedArrayBuffer, vscode: typeof vscodeApi): () => Linter {
	let started: Linter | undefined;

	return function() {
		if (started !== undefined) {
			return started;
		}

		const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module", "name": "eslint" });
		const pending = new Map<number, { "resolve": (linted: Linted) => void; "reject": (error: Error) => void }>();
		const { store, disk, tmp } = sharedStores();
		const synced = new SharedArrayBuffer(4);
		let next = 0;
		let loaded = false;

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
				loaded = true;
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

		const one: Linter = {
			"worker": worker,
			"loaded": () => loaded,
			"lint": async function(file, text, fix = false) {
				next += 1;

				const id = next;
				const { promise, resolve, reject } = Promise.withResolvers<Linted>();

				pending.set(id, { "resolve": resolve, "reject": reject });
				worker.postMessage({
					"id": id,
					"file": file,
					"text": text,
					"fix": fix
				} satisfies Linting);

				return promise.catch(function(error: unknown) {
					// (ESLint that couldn't load is loaded again for the next file)
					failed(error as Error);

					throw error;
				});
			}
		};

		started = one;

		return one;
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
export function installEslint(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, parent: Logger = log): Eslint | undefined {
	if (buffer === undefined) {
		return undefined;
	}

	const problems = vscode.languages.createDiagnosticCollection("eslint");
	const worker = starter(buffer, vscode);
	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	async function lint(document: vscodeApi.TextDocument): Promise<void> {
		if (!LANGUAGES.has(document.languageId) || vscode.workspace.getWorkspaceFolder(document.uri) === undefined) {
			return;
		}

		using span = parent.span("editor.eslint.lint", { "path": document.uri.path });
		const { version } = document;

		try {
			const linter = worker();
			const linting = linter.lint(document.uri.path, document.getText());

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

	// The text with what ESLint can fix in it fixed: undefined when there's nothing to, or it'd take too long.
	async function fixedText(path: string, text: string, as: string): Promise<string | undefined> {
		using span = parent.span("editor.eslint.fix", { "path": path, "as": as });
		const linter = worker();

		// A save while ESLint loads, 63 s for this repository on a fresh page, is made as the file is, at once: one kept
		// waiting even a moment spans the extensions that register their code actions as a page starts, and VS Code drops a
		// save whose code actions' providers changed while it asked them.
		if (!linter.loaded()) {
			span.end({ "fixed": false, "loading": true });

			return undefined;
		}

		// (and one whose fix takes longer than one does once ESLint is loaded is made as the file is too)
		const fixing = linter.lint(path, text, true);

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

	// What ESLint can fix, fixed as the file is saved: settings-defaults.jsonc asks for source.fixAll.eslint on save, as
	// the vscode-eslint extension has it. Only when asked for by that kind, so a light bulb doesn't lint the file again.
	const fixAll = vscode.CodeActionKind.SourceFixAll.append("eslint");

	vscode.languages.registerCodeActionsProvider(selector, {
		"provideCodeActions": async function(document, _range, context, token) {
			if (context.only?.contains(fixAll) !== true) {
				return [];
			}

			const edits = await fixed(document, "fixAll");

			// WORKAROUND: VS Code drops a save, and says nothing, when any extension registers or lets go of a code action
			// provider while it waits for these. It's saved again, once VS Code is done with the one it dropped. (only what a
			// save asked for: Fix All, run by a person, is invoked)
			if (token.isCancellationRequested && context.triggerKind === vscode.CodeActionTriggerKind.Automatic) {
				setTimeout(function() {
					if (document.isDirty) {
						parent.info("saved again, as VS Code dropped the save", { "path": document.uri.path });
						void document.save();
					}
				}, 0);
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
		"provideDocumentFormattingEdits": async function(document) {
			return fixed(document, "format");
		}
	});

	return {
		"lint": async (file, text) => (await worker().lint(file, text)).messages,
		"fix": async (file, text) => await fixedText(file, text, "made") ?? text
	};
}
