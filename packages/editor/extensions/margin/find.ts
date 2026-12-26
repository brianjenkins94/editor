import type { Archive } from "@brianjenkins94/clp";
import type { TraceValue } from "./traces";
import { Anchors } from "@brianjenkins94/editor-api/anchors";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { keptArchives, rootOf } from "./runs";
import { showKept } from "./values";

interface Kept { "file": string; "archive": Archive }

// (one value on one piece of code, however many turns and runs saw it: placed by the latest)
interface Seen extends Kept { "row": number; "value": TraceValue; "times": number; "runs": Set<number>; "at": string }

type SeenItem = vscode.QuickPickItem & { "seen": Seen };

const TITLE = "Find a value runs saw";
const SHOWN = 200;
const TYPED_FOR = 200;

function counted(count: number, what: string): string {
	return `${String(count)} ${what}${count === 1
		? ""
		: "s"}`;
}

async function seenOf(archives: readonly Kept[], typed: string, going: () => boolean): Promise<Seen[]> {
	const text = typed.toLowerCase();
	const seen = new Map<string, Seen>();

	for (const { file, archive } of archives) {
		const ranAt = new Map<number, string>();

		for await (const { path } of archive.search((value) => value.toLowerCase().includes(text), "value")) {
			const row = path[0] as number;
			const value = await archive.read(path.slice(0, -1)) as unknown as TraceValue;

			// (which way a branch went, kept as 0 or 1)
			if (value.kind === "branch") {
				continue;
			}

			const key = JSON.stringify([
				file,
				value.span ?? value.line,
				value.name,
				value.value
			]);
			const at = ranAt.get(row) ?? await archive.read([row, "at"]) as string;
			const known = seen.get(key);

			ranAt.set(row, at);

			if (known === undefined) {
				if (seen.size === SHOWN) {
					return [
						...seen.values()
					];
				}

				seen.set(key, {
					"file": file,
					"archive": archive,
					"row": row,
					"value": value,
					"times": 1,
					"runs": new Set([row]),
					"at": at
				});
			} else {
				known.times += 1;
				known.runs.add(row);

				if (at > known.at) {
					Object.assign(known, { "row": row, "value": value, "at": at });
				}
			}
		}

		if (!going()) {
			return [];
		}
	}

	return [
		...seen.values()
	].toSorted((left, right) => right.at.localeCompare(left.at));
}

function itemOf(seen: Seen): SeenItem {
	const { file, value, times, runs, at } = seen;

	return {
		"label": value.value ?? "",
		"description": value.name,
		// (the place is here, not beside the value, as a long value would push it out of sight)
		"detail": `${file}:${String(value.line + 1)}, ${counted(times, "time")} in ${counted(runs.size, "run")}, last ${new Date(at).toLocaleString()}`,
		"alwaysShow": true,
		"seen": seen
	};
}

async function show({ file, archive, row, value }: Seen): Promise<void> {
	const uri = vscode.Uri.joinPath(rootOf(), file);
	const document = await vscode.workspace.openTextDocument(uri);
	const text = document.getText();
	const source = await archive.read([row, "source"]) as string | undefined;
	let line: number | undefined = value.line;

	if (source !== text) {
		[line] = source === undefined || value.at === undefined
			? []
			: await new Anchors(vscode, uri.path, source).lines(text, [value.at]);
	}

	await vscode.window.showTextDocument(document, line === undefined
		? {}
		: {
				"selection": new vscode.Range(line, 0, line, 0)
			});

	if (line === undefined) {
		void vscode.window.showInformationMessage(`The code that saw ${value.value ?? "this"} isn't in ${file} any more.`);
	}

	if (await showKept(uri.toString(), await archive.read([row, "id"]) as string, value)) {
		await refreshPane(vscode.commands, "margin", uri.toString());
	}
}

export function findValue(): void {
	const pick = vscode.window.createQuickPick<SeenItem>();
	const archives: Promise<Kept[]> = Array.fromAsync(keptArchives());
	let asked = 0;

	const search = async (typed: string): Promise<void> => {
		asked += 1;

		const turn = asked;
		const going = (): boolean => turn === asked;

		await new Promise((resolve) => {
			setTimeout(resolve, TYPED_FOR);
		});

		if (!going()) {
			return;
		}

		pick.busy = true;

		const seen = typed.trim() === ""
			? []
			: await seenOf(await archives, typed.trim(), going);

		if (going()) {
			pick.busy = false;
			pick.items = seen.map(itemOf);
			pick.title = seen.length === SHOWN
				? `${TITLE}: the first ${String(SHOWN)}`
				: TITLE;
		}
	};

	const failed = (error: unknown): void => {
		pick.busy = false;
		void vscode.window.showErrorMessage(`The runs kept couldn't be searched: ${String(error)}`);
	};

	pick.title = TITLE;
	pick.placeholder = "A value, or part of one";
	pick.onDidChangeValue((typed) => {
		search(typed).catch(failed);
	});
	pick.onDidAccept(() => {
		const [item] = pick.selectedItems;

		if (item !== undefined) {
			pick.hide();
			show(item.seen).catch((error: unknown) => {
				void vscode.window.showErrorMessage(`${item.seen.file} couldn't be shown: ${String(error)}`);
			});
		}
	});
	pick.onDidHide(() => {
		asked += 1;
		pick.dispose();
	});
	pick.show();
	archives.catch(failed);
}
