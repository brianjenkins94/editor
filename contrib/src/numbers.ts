import type { SpanRef } from "@brianjenkins94/editor-api/annotations";
import type { PaneContent, PaneItem } from "@brianjenkins94/editor-api/pane";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";

const VIEW = "contrib.numbers";
const SET = "contrib.setNumber";

const shown = new Map<string, PaneContent | undefined>();

function numbersIn(document: vscode.TextDocument) {
	return [...document.getText().matchAll(/^(?<before>[\t ]*(?:export )?const (?<name>\w+) = )(?<value>-?\d+(?:\.\d+)?);/gmu)].map(function({ index, groups }) {
		const start = index + groups["before"].length;

		return {
			"name": groups["name"],
			"value": groups["value"],
			"start": start,
			"end": start + groups["value"].length
		};
	});
}

// Each number is placed by the span of code it is, so it stays on its code as the file's edited. A file that doesn't parse,
// halfway through an edit, keeps what it had.
async function contentOf(uri: string): Promise<PaneContent | undefined> {
	const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
	const numbers = numbersIn(document);
	const refs = await annotations(vscode.commands).refer(document.getText(), document.uri.path, numbers);

	if (!("value" in refs)) {
		return shown.get(uri);
	}

	const items = numbers.flatMap(function({ name, value }, index): PaneItem[] {
		const ref = refs.value[index];

		// (nothing, which comes as null from the page)
		if (ref === undefined || ref === null) {
			return [];
		}

		const set = (title: string, to?: number) => ({
			"title": title,
			"command": SET,
			"arguments": to === undefined
				? [uri, ref]
				: [uri, ref, String(to)]
		});

		return [
			{
				"id": name,
				"at": { "ref": ref },
				// (what's typed is the command's last argument)
				"content": { "label": name, "input": { "value": value, "submit": set("Set") } },
				"actions": [set("−1", Number(value) - 1), set("+1", Number(value) + 1)]
			}
		];
	});

	shown.set(uri, items.length > 0
		? { "items": items }
		: undefined);

	return shown.get(uri);
}

// The code is what's changed, and the pane follows it: the editor asks for a file's content again whenever it changes.
// The number is found by its span, as the file may have changed since the pane was drawn.
async function setNumber(uri: string, ref: SpanRef, value: string): Promise<void> {
	if (!/^-?\d+(?:\.\d+)?$/u.test(value.trim())) {
		throw new Error(`"${value}" isn't a number.`);
	}

	const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
	const found = await annotations(vscode.commands).resolve(document.getText(), document.uri.path, [ref]);
	const candidate = "value" in found
		? found.value[0].candidate
		: undefined;

	if (candidate?.start === undefined || (candidate.file ?? document.uri.path) !== document.uri.path) {
		throw new Error("Unable to find that number.");
	}

	const edit = new vscode.WorkspaceEdit();

	edit.replace(document.uri, new vscode.Range(document.positionAt(candidate.start), document.positionAt(candidate.end)), value.trim());
	await vscode.workspace.applyEdit(edit);
}

export function numbersPane(): vscode.Disposable[] {
	const commands = [
		// (the editor shows nothing for a view that fails, and doesn't say why)
		vscode.commands.registerCommand(`${VIEW}.paneView`, async (uri: string) => contentOf(uri).catch(function(error: unknown) {
			console.error(`${VIEW} failed`, error);
		})),
		vscode.commands.registerCommand(SET, setNumber)
	];

	// (a file already shown was asked about before there was anything to answer)
	void refreshPane(vscode.commands, VIEW);

	return commands;
}
