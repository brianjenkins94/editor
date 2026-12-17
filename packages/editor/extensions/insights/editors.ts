import type { EvidenceStore } from "@brianjenkins94/editor-api/evidence";
import * as vscode from "vscode";

export const CODE = /\.[cm]?[jt]sx?$/u;

export const CODE_SELECTOR = [
	"typescript",
	"typescriptreact",
	"javascript",
	"javascriptreact"
].map((language) => ({ "language": language }));

const TYPING_MS = 400;

// What's drawn in the visible editors from a file's evidence: drawn again as one is shown or typed in, and the file
// checked again as its evidence changes, as it's shown, and once typing stops.
export function watchEditors(store: EvidenceStore, draw: (editor: vscode.TextEditor) => void, check: (document: vscode.TextDocument) => Promise<void>): vscode.Disposable[] {
	let typing: ReturnType<typeof setTimeout> | undefined;

	return [
		store.onDidChange((file) => {
			for (const editor of vscode.window.visibleTextEditors.filter((candidate) => vscode.workspace.asRelativePath(candidate.document.uri, false) === file)) {
				void check(editor.document);
			}
		}),
		vscode.window.onDidChangeVisibleTextEditors((editors) => {
			for (const editor of editors) {
				draw(editor);
				void check(editor.document);
			}
		}),
		vscode.workspace.onDidChangeTextDocument((event) => {
			if (event.contentChanges.length > 0) {
				for (const editor of vscode.window.visibleTextEditors.filter((candidate) => candidate.document === event.document)) {
					draw(editor);
				}

				clearTimeout(typing);
				typing = setTimeout(() => {
					void check(event.document);
				}, TYPING_MS);
			}
		})
	];
}
