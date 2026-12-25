import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import { serve } from "@brianjenkins94/hub";

const PROBLEMS = 200;
const SELECTED_CHARACTERS = 10_000;
const SEVERITIES = ["error", "warning", "info", "hint"];

export interface Problem { "path": string; "line": number; "column": number; "severity": string; "source"?: string; "code"?: string; "message": string }

// What a person sees in the editor, for an agent they say "this" to (F-39): what's open, where they are in it, and what
// the Problems view lists.
export function installEditorState(vscode: typeof vscodeApi, hub: Hub): void {
	const pathOf = (uri: vscodeApi.Uri): string => (uri.scheme === "file"
		? vscode.workspace.asRelativePath(uri, false)
		: uri.toString());

	// (a tab by what it shows: a file, a file beside the one it's compared with, or by its name, as a webview or a terminal)
	const shownIn = ({ input, label }: vscodeApi.Tab) => {
		if (input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff) {
			return { "path": pathOf(input.modified), "comparedWith": pathOf(input.original) };
		}

		return input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook
			? { "path": pathOf(input.uri) }
			: { "label": label };
	};

	serve(hub, "editor.state", function() {
		const active = vscode.window.activeTextEditor;

		return {
			...active === undefined
				? {}
				: {
						"active": {
							"path": pathOf(active.document.uri),
							"line": active.selection.active.line + 1,
							"column": active.selection.active.character + 1,
							"selected": active.selections.filter((selection) => !selection.isEmpty).map((selection) => ({
								"from": selection.start.line + 1,
								"to": selection.end.line + 1,
								"text": active.document.getText(selection).slice(0, SELECTED_CHARACTERS)
							})),
							"visible": active.visibleRanges.map(({ start, end }) => ({ "from": start.line + 1, "to": end.line + 1 }))
						}
					},
			"tabs": vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => ({
				...shownIn(tab),
				"group": group.viewColumn,
				"active": tab.isActive,
				"dirty": tab.isDirty,
				"preview": tab.isPreview
			}))),
			"unsaved": vscode.workspace.textDocuments.filter((document) => document.isDirty).map((document) => pathOf(document.uri))
		};
	});

	serve(hub, "editor.problems", function(args) {
		const { path } = (args ?? {}) as { "path"?: string };
		const within = path?.replace(/\/+$/u, "") ?? "";
		const found = vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) => diagnostics.map((diagnostic): Problem => ({
			"path": pathOf(uri),
			"line": diagnostic.range.start.line + 1,
			"column": diagnostic.range.start.character + 1,
			"severity": SEVERITIES[diagnostic.severity],
			"source": diagnostic.source,
			"code": diagnostic.code === undefined
				? undefined
				: String(typeof diagnostic.code === "object"
					? diagnostic.code.value
					: diagnostic.code),
			"message": diagnostic.message
		}))).filter((problem) => within === "" || problem.path === within || problem.path.startsWith(within + "/")).toSorted((one, other) => SEVERITIES.indexOf(one.severity) - SEVERITIES.indexOf(other.severity) || one.path.localeCompare(other.path) || one.line - other.line);

		return {
			"problems": found.slice(0, PROBLEMS),
			"errors": found.filter(({ severity }) => severity === "error").length,
			"warnings": found.filter(({ severity }) => severity === "warning").length,
			"total": found.length
		};
	});
}
