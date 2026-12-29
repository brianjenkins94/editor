import type { PaneGroup } from "@brianjenkins94/editor-api/pane";
import type { Statement, Step } from "./steps";
import { piecesOf } from "@brianjenkins94/bablr-language-ts/pieces";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { moved, statementsIn, stepsIn } from "./steps";

const VIEW = "boxes";

const CODE = new Set(["javascript", "javascriptreact", "typescript", "typescriptreact"]);

const TYPING_MS = 400;

// A file's steps, moved with what's typed since they were read; whether it's been read to its end, and in one piece, as
// it can't be in several; and what's been asked of each piece.
interface Known { "steps": Step[]; "read": boolean; "whole": boolean; "pieces": Map<string, Promise<Statement[] | undefined>> }

async function statementsOf(text: string): Promise<Statement[] | undefined> {
	const answer = await annotations(vscode.commands).spans(text);

	return "value" in answer
		? statementsIn(text, answer.value)
		: undefined;
}

// A box around each step of a file shown.
export function installBoxes(context: vscode.ExtensionContext, stateOf: (uri: string, from: number, to: number) => PaneGroup["state"]): void {
	const known = new Map<string, Known>();
	const reading = new Set<string>();

	// The statements of `text`, each piece asked for on its own, so as many are parsed side by side as there are workers for
	// (F-78), and only what's changed is asked for again. `far` hears of them from the top as they come, until it says stop.
	const inPieces = async (text: string, file: Known, far: (statements: Statement[]) => boolean): Promise<Statement[] | undefined> => {
		const texts = piecesOf(text);
		const ready = new Set<number>();

		file.pieces = new Map(texts.map((piece) => [piece, file.pieces.get(piece) ?? statementsOf(piece)]));

		const asked = texts.map((piece) => file.pieces.get(piece));

		for (const [index, piece] of texts.entries()) {
			void asked[index].then((found) => {
				ready.add(index);

				// (it's asked for again, if it's still there)
				if (found === undefined) {
					file.pieces.delete(piece);
				}
			});
		}

		const statements: Statement[] = [];
		let offset = 0;

		for (const [index, piece] of texts.entries()) {
			const found = await asked[index];

			if (found === undefined) {
				return undefined;
			}

			for (const statement of found) {
				statements.push({ ...statement, "start": statement.start + offset, "end": statement.end + offset });
			}

			offset += piece.length;

			if (!ready.has(index + 1) && !far(statements)) {
				return undefined;
			}
		}

		return statements;
	};

	// (once at a time for each file: typed in as it's read, it's read again after)
	const read = async (document: vscode.TextDocument): Promise<void> => {
		const uri = document.uri.toString();

		if (document.uri.scheme !== "file" || !CODE.has(document.languageId) || reading.has(uri)) {
			return;
		}

		reading.add(uri);

		const file: Known = known.get(uri) ?? {
			"steps": [],
			"read": false,
			"whole": false,
			"pieces": new Map()
		};
		const { version } = document;
		const text = document.getText();
		const current = (): boolean => !document.isClosed && document.version === version;
		const show = (statements: Statement[]): void => {
			file.steps = stepsIn(text, statements);
			void refreshPane(vscode.commands, VIEW, uri);
		};

		known.set(uri, file);

		let statements = file.whole
			? undefined
			: await inPieces(text, file, (far) => {
					// (one read before has all its boxes, and keeps them until it's read again)
					if (current() && !file.read) {
						show(far);
					}

					return current();
				});

		// (a piece of a file that's been read in pieces doesn't parse halfway through an edit; of one that hasn't, it may be
		// cut inside a template)
		if (statements === undefined && current() && (file.whole || !file.read)) {
			statements = await statementsOf(text);
			file.whole ||= statements !== undefined;
		}

		reading.delete(uri);

		if (current()) {
			file.read = true;

			if (statements !== undefined) {
				show(statements);
			}
		} else if (document.isClosed) {
			// (opened again since, it's another document)
			readShown();
		} else {
			await read(document);
		}
	};

	function readShown(): void {
		for (const { document } of vscode.window.visibleTextEditors) {
			// (one with none may not have had BABLR to ask yet)
			if ((known.get(document.uri.toString())?.steps.length ?? 0) === 0) {
				void read(document);
			}
		}
	}

	let typing: ReturnType<typeof setTimeout> | undefined;

	context.subscriptions.push(
		vscode.commands.registerCommand(`${VIEW}.paneView`, (uri: unknown) => {
			const document = vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri);
			const steps = document === undefined
				? undefined
				: known.get(document.uri.toString())?.steps;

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
			const file = known.get(uri);

			if (file !== undefined && contentChanges.length > 0) {
				file.steps = file.steps.map((step) => contentChanges.reduce((at, { rangeOffset, rangeLength, text }) => moved(at, { "offset": rangeOffset, "length": rangeLength, "text": text }), step));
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
