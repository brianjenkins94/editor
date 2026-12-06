import type { PaneContent } from "@brianjenkins94/editor-api/pane";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { installCoverage } from "./coverage";
import { endMarks, installValues, runsShown, valueItems, valuesState } from "./values";

const VIEW = "margin";

export function activate(context: vscode.ExtensionContext): void {
	installCoverage(context);

	const redraw = (uri: string): void => {
		void refreshPane(vscode.commands, VIEW, uri);
	};

	installValues(context, undefined, redraw, () => undefined);

	context.subscriptions.push(
		vscode.commands.registerCommand("margin.paneView", async (uri: unknown): Promise<PaneContent | undefined> => {
			if (typeof uri !== "string") {
				return undefined;
			}

			const text = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri)?.getText();
			const items = valueItems(uri, text);
			const marks = endMarks(uri);
			const runs = runsShown(uri);

			return items.length === 0 && marks.length === 0 && runs.runs === undefined
				? undefined
				: { "items": items, "marks": marks, ...runs };
		}),
		vscode.commands.registerCommand("margin.state", async (file: unknown) => {
			const uri = vscode.Uri.file(String(file)).toString();
			const text = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri)?.getText();

			return {
				"file": vscode.workspace.asRelativePath(vscode.Uri.parse(uri), false),
				...await valuesState(uri, text)
			};
		})
	);
}
