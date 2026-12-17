import * as vscode from "vscode";

export type PlaceItem = vscode.QuickPickItem & { "place"?: { "file": string; "line": number } };

// A list of places in the workspace's files, each shown as it's come to and opened as it's picked.
export function placePicker(root: vscode.Uri, items: PlaceItem[]): vscode.QuickPick<PlaceItem> {
	const pick = vscode.window.createQuickPick<PlaceItem>();
	const open = async (item: PlaceItem | undefined, preview: boolean): Promise<void> => {
		if (item?.place === undefined) {
			return;
		}

		const at = new vscode.Position(item.place.line - 1, 0);

		await vscode.window.showTextDocument(vscode.Uri.joinPath(root, item.place.file), {
			"selection": new vscode.Range(at, at),
			"preview": true,
			"preserveFocus": preview
		});
	};

	pick.matchOnDescription = true;
	pick.items = items;
	pick.onDidChangeActive(([item]) => {
		void open(item, true);
	});
	pick.onDidAccept(() => {
		const [item] = pick.selectedItems;

		pick.hide();
		void open(item, false);
	});
	pick.onDidHide(() => {
		pick.dispose();
	});

	return pick;
}
