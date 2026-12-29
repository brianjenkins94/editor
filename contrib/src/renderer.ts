import * as vscode from "vscode";

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

// "Reopen Editor With…" switches a file to it. The file's text stays the truth: it's drawn from that, and a change made
// here would be a WorkspaceEdit, as the pane's are.
export function renderer(): vscode.Disposable {
	return vscode.window.registerCustomEditorProvider("contrib.renderer", {
		"resolveCustomTextEditor": function(document, panel) {
			const draw = () => {
				panel.webview.html = `<!doctype html><meta charset="utf-8"><pre>${document.getText().replace(/[&<>]/gu, (character) => ENTITIES[character])}</pre>`;
			};
			const changes = vscode.workspace.onDidChangeTextDocument(function(event) {
				if (event.document === document) {
					draw();
				}
			});

			panel.onDidDispose(() => changes.dispose());
			draw();
		}
	});
}
