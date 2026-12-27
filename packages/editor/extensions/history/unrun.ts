import type { Placed } from "@brianjenkins94/editor-api/evidence";
import type { DeclarationGraph } from "@brianjenkins94/util/silo/graph";
import type { FileAnalysis } from "@brianjenkins94/util/silo/ts-analysis";
import type { PlaceItem } from "./place-picker";
import type { Unrun, UnrunKind } from "./unrun-of";
import type { WorkspaceView } from "./workspace";
import { ownersOf } from "@brianjenkins94/backlog/ownership";
import { evidenceStore } from "@brianjenkins94/editor-api/evidence";
import * as vscode from "vscode";
import { placePicker } from "./place-picker";
import { unrunOf } from "./unrun-of";

const GROUPS: [UnrunKind, string][] = [
	["nothing", "Nothing calls it, nothing ran it"],
	["exported", "Exported, nothing here names it or ran it"],
	["called", "Called, but nothing ran it"],
	["used", "Ran in use, no test runs it"]
];

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;

// (what any run did there: a statement reached, a value seen, an arm taken)
const ran = ({ evidence }: Placed): boolean => (evidence.reached?.ever ?? 0) > 0 || (evidence.value?.seen ?? 0) > 0 || (evidence.branch?.arms.some((count) => count > 0) ?? false);

export interface UnrunView {
	"read": (graph: DeclarationGraph, analyses: ReadonlyMap<string, FileAnalysis>) => void;
}

// What Nothing Ran… (F-67): each declaration of the program's that no test ran, by everyone's kept evidence, grouped by
// whether anything calls it, and whether a run in use did, each with the feature whose record owns its file.
export function unrunView(context: vscode.ExtensionContext, root: vscode.Uri, view: WorkspaceView, fresh: () => Promise<void>): UnrunView {
	let program: { "graph": DeclarationGraph; "analyses": ReadonlyMap<string, FileAnalysis> } | undefined;
	const store = evidenceStore(vscode, context.subscriptions);

	// By file, the lines a test ran (from 0), and the spans any run did something at.
	async function ranIn(files: string[], texts: ReadonlyMap<string, string>): Promise<{ "tested": Record<string, Set<number>>; "used": Record<string, [number, number][]> }> {
		const tests = new Set((await store.tests()).map((reacher) => reacher.key));
		const evidenced = new Set(await store.files());
		const tested: Record<string, Set<number>> = {};
		const used: Record<string, [number, number][]> = {};

		for (const file of files.filter((each) => evidenced.has(each))) {
			const text = texts.get(file) ?? "";

			for (const placed of await store.placedIn(file, text)) {
				if ((placed.evidence.reached?.by ?? []).some((key) => tests.has(key))) {
					for (let line = lineOf(text, placed.start); line <= lineOf(text, placed.end); line += 1) {
						(tested[file] ??= new Set()).add(line);
					}
				}

				if (ran(placed)) {
					(used[file] ??= []).push([placed.start, placed.end]);
				}
			}
		}

		return { "tested": tested, "used": used };
	}

	// (on the activity line, F-228, which the workbench keeps)
	async function under<T>(title: string, work: () => Promise<T>): Promise<T> {
		void vscode.commands.executeCommand("editor.does", "unrun", { "title": title, "state": "running" });

		try {
			return await work();
		} finally {
			void vscode.commands.executeCommand("editor.does", "unrun", undefined);
		}
	}

	async function show(): Promise<void> {
		await under("What nothing ran: reading the program", fresh);

		if (program === undefined) {
			void vscode.window.showInformationMessage("The program isn't read yet: TypeScript's server is still reading it. Try again in a moment.");

			return;
		}

		const { graph, analyses } = program;
		const unrun = await under("What nothing ran: reading what runs did", async () => {
			const { texts } = await view.workspace();
			const { tested, used } = await ranIn([
				...analyses.keys()
			], texts);

			return unrunOf({
				"graph": graph,
				"analyses": analyses,
				"texts": texts,
				"tested": tested,
				"used": used
			});
		});
		const records = await view.records();
		const featureOf = (file: string): string => ownersOf(records, file).join(", ") || "no feature";
		const said = (each: Unrun, kind: UnrunKind): string => `${each.file}:${String(each.line)} · ${featureOf(each.file)}${kind === "called"
			? ` · ${String(each.callers)} caller${each.callers === 1
				? ""
				: "s"}`
			: ""}`;

		const items = GROUPS.flatMap(([kind, label]): PlaceItem[] => {
			const these = unrun.filter((each) => each.kind === kind);

			return these.length === 0
				? []
				: [
						{ "label": `${label} (${String(these.length)})`, "kind": vscode.QuickPickItemKind.Separator },
						...these.map((each) => ({
							"label": each.name,
							"description": said(each, kind),
							"detail": each.text,
							"place": each
						}))
					];
		});
		const pick = placePicker(root, items);

		pick.title = `What nothing ran: ${String(unrun.length)} declarations no test ran`;
		pick.placeholder = "A declaration, a file or a feature";
		pick.matchOnDetail = true;
		pick.buttons = [
			{
				"iconPath": new vscode.ThemeIcon("list-flat"),
				"tooltip": "Open the list as a document"
			}
		];
		pick.onDidTriggerButton(async () => {
			pick.hide();

			const document = await vscode.workspace.openTextDocument({
				"language": "markdown",
				"content": [
					`# ${pick.title ?? "What nothing ran"}`,
					...GROUPS.flatMap(([kind, label]) => {
						const these = unrun.filter((each) => each.kind === kind);

						return these.length === 0
							? []
							: [
									"",
									`## ${label} (${String(these.length)})`,
									"",
									...these.map((each) => `- \`${each.name}\` ${said(each, kind)}`)
								];
					}),
					""
				].join("\n")
			});

			await vscode.window.showTextDocument(document);
		});
		pick.show();
	}

	context.subscriptions.push(vscode.commands.registerCommand("history.unrun.show", show));

	return {
		"read": (graph, analyses) => {
			program = { "graph": graph, "analyses": analyses };
		}
	};
}
