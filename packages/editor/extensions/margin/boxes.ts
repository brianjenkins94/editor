import type { PaneGroup } from "@brianjenkins94/editor-api/pane";
import type { Step } from "./steps";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { moved, stepsIn } from "./steps";

const VIEW = "boxes";

const CODE = new Set(["javascript", "javascriptreact", "typescript", "typescriptreact"]);

const TYPING_MS = 400;

// A box around each step of a file shown, its steps as they were last read, moved with what's typed since.
export function installBoxes(context: vscode.ExtensionContext, stateOf: (uri: string, from: number, to: number) => PaneGroup["state"]): void {
	const known = new Map<string, Step[]>();
	const reading = new Set<string>();

	// (once at a time for each file: typed in as it's read, it's read again after)
	const read = async (document: vscode.TextDocument): Promise<void> => {
		const uri = document.uri.toString();

		if (document.uri.scheme !== "file" || !CODE.has(document.languageId) || reading.has(uri)) {
			return;
		}

		reading.add(uri);

		const { version } = document;
		const text = document.getText();
		const answer = await annotations(vscode.commands).spans(text);

		reading.delete(uri);

		if (document.isClosed) {
			return;
		}

		if (document.version !== version) {
			await read(document);
		} else if ("value" in answer) {
			known.set(uri, stepsIn(text, answer.value));
			void refreshPane(vscode.commands, VIEW, uri);
		}
	};

	const readShown = (): void => {
		for (const { document } of vscode.window.visibleTextEditors) {
			if (!known.has(document.uri.toString())) {
				void read(document);
			}
		}
	};

	let typing: ReturnType<typeof setTimeout> | undefined;

	context.subscriptions.push(
		vscode.commands.registerCommand(`${VIEW}.paneView`, (uri: unknown) => {
			const document = vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri);
			const steps = document === undefined
				? undefined
				: known.get(document.uri.toString());

			return steps === undefined || steps.length === 0
				? undefined
				: {
						"items": [],
						"groups": steps.map(({ start, end, label, comment }): PaneGroup => {
							const from = document.positionAt(start).line;
							const to = document.positionAt(end).line;
							const state = stateOf(document.uri.toString(), from, to);

							return {
								"id": String(start),
								"at": { "lines": [from, to] },
								"label": label,
								...comment === undefined
									? {}
									: { "title": comment },
								...state === undefined
									? {}
									: { "state": state }
							};
						})
					};
		}),
		vscode.window.onDidChangeVisibleTextEditors(readShown),
		vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
			const uri = document.uri.toString();
			const steps = known.get(uri);

			if (steps !== undefined && contentChanges.length > 0) {
				known.set(uri, steps.map((step) => contentChanges.reduce((at, { rangeOffset, rangeLength, text }) => moved(at, { "offset": rangeOffset, "length": rangeLength, "text": text }), step)));
				clearTimeout(typing);
				typing = setTimeout(() => {
					void read(document);
				}, TYPING_MS);
			}
		}),
		vscode.workspace.onDidCloseTextDocument(({ uri }) => {
			known.delete(uri.toString());
		})
	);
	readShown();
}
