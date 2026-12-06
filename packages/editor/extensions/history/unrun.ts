import type { Placed } from "@brianjenkins94/editor-api/evidence";
import type { DeclarationGraph } from "@brianjenkins94/util/silo/graph";
import type { FileAnalysis } from "@brianjenkins94/util/silo/ts-analysis";
import type { Unrun, UnrunKind } from "./unrun-of";
import type { WorkspaceView } from "./workspace";
import { evidenceStore } from "@brianjenkins94/editor-api/evidence";
import { parseReachers } from "@brianjenkins94/util/silo/evidence";
import * as vscode from "vscode";
import { unrunOf } from "./unrun-of";
import { ownersOf } from "./workspace";

const EVIDENCE = ".silo/evidence";

const GROUPS: [UnrunKind, string][] = [
	["nothing", "Nothing calls it, nothing ran it"],
	["exported", "Exported, nothing here names it or ran it"],
	["called", "Called, but nothing ran it"],
	["used", "Ran in use, no test runs it"]
];

// (a way in's reach, or a run's, is named for what it is, `command|editor.find` or `run|app.ts`; a test's is its titles)
const isTest = (name: string): boolean => !/^[a-z][a-z ]*\|/u.test(name);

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

	// The keys of the tests whose runs are kept, as each environment's list of what reached code names them.
	async function testKeys(): Promise<Set<string>> {
		const folder = vscode.Uri.joinPath(root, EVIDENCE);
		const keys = new Set<string>();
		const listed = async (uri: vscode.Uri): Promise<[string, vscode.FileType][]> => Promise.resolve(vscode.workspace.fs.readDirectory(uri)).catch(() => []);

		for (const [user, type] of await listed(folder)) {
			if (type === vscode.FileType.Directory) {
				for (const [name, kind] of await listed(vscode.Uri.joinPath(folder, user))) {
					if (kind === vscode.FileType.File && name.endsWith(".jsonl")) {
						const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, user, name)));

						for (const reacher of parseReachers(text).filter((each) => isTest(each.name))) {
							keys.add(reacher.key);
						}
					}
				}
			}
		}

		return keys;
	}

	// By file, the lines a test ran (from 0), and the spans any run did something at.
	async function ranIn(files: string[], texts: ReadonlyMap<string, string>): Promise<{ "tested": Record<string, Set<number>>; "used": Record<string, [number, number][]> }> {
		const tests = await testKeys();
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

	async function show(): Promise<void> {
		await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": "What nothing ran: reading the program" }, fresh);

		if (program === undefined) {
			void vscode.window.showInformationMessage("The program isn't read yet: TypeScript's server is still reading it. Try again in a moment.");

			return;
		}

		const { graph, analyses } = program;
		const unrun = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": "What nothing ran: reading what runs did" }, async () => {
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

		type Item = vscode.QuickPickItem & { "place"?: Unrun };
		const items: Item[] = GROUPS.flatMap(([kind, label]): Item[] => {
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
		const open = async (place: Unrun, preview: boolean): Promise<void> => {
			const at = new vscode.Position(place.line - 1, 0);

			await vscode.window.showTextDocument(vscode.Uri.joinPath(root, place.file), {
				"selection": new vscode.Range(at, at),
				"preview": true,
				"preserveFocus": preview
			});
		};

		const pick = vscode.window.createQuickPick<Item>();

		pick.title = `What nothing ran: ${String(unrun.length)} declarations no test ran`;
		pick.placeholder = "A declaration, a file or a feature";
		pick.matchOnDescription = true;
		pick.matchOnDetail = true;
		pick.items = items;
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
		pick.onDidChangeActive(([item]) => {
			if (item?.place !== undefined) {
				void open(item.place, true);
			}
		});
		pick.onDidAccept(() => {
			const [item] = pick.selectedItems;

			pick.hide();

			if (item?.place !== undefined) {
				void open(item.place, false);
			}
		});
		pick.onDidHide(() => {
			pick.dispose();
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
