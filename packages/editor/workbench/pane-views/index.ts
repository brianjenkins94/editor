import type { PaneAt, PaneCell, PaneCommand, PaneContent, PaneGroup, PaneItem, PaneViewDeclaration } from "@brianjenkins94/editor-api/pane";
import type { PaneMark as FrameMark, PaneEntry, PaneView } from "@brianjenkins94/monaco-vscode-api/main";
import type { Pick, Value, ValueRow } from "@brianjenkins94/value-row";
import type * as vscodeApi from "vscode";
import type { NativeDrawing } from "./pane-native";
import { Anchors } from "@brianjenkins94/editor-api/anchors";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { extensionContributions, onExtensionsChanged, renderMarkdown, rollPaneBall, showPane, showPaneRuns, showPaneViews } from "@brianjenkins94/monaco-vscode-api/main";
import { splitButton } from "@brianjenkins94/split-button";
import { statusLine } from "@brianjenkins94/status-line";
import { valueRow } from "@brianjenkins94/value-row";
import { variantText } from "theme/styles/components";
import { marginStyles } from "theme/styles/margin";
import { paneViewsStyles } from "theme/styles/pane-views";
import { blocksOf, hasBlocks, renderBlocks } from "./pane-blocks";
import { installNativeFace } from "./pane-native";
import "@brianjenkins94/pane-tabs";
import "theme/components/input";

const MARGIN = "margin";

const MARK_CLASSES: Record<string, string> = {
	"ran": "coverage-ran",
	"partial": "coverage-partial",
	"missed": "coverage-missed",
	"crashed": "run-crashed",
	"stopped": "run-stopped",
	"rule": "rule-placed",
	"rule-uncertain": "rule-placed uncertain"
};

const STATE_TEXT: Record<string, string> = { "ran": "ran", "partial": "partly ran", "missed": "didn't run" };
const STATE_VARIANTS = { "ran": "wa-success", "partial": "wa-warning", "missed": "wa-danger" };
const TONE_VARIANTS = {
	"question": "wa-brand",
	"info": "wa-neutral",
	"warning": "wa-warning",
	"error": "wa-danger"
};

interface Placed { "item": PaneItem; "fromLine": number; "toLine": number }

interface Columns { "run": string; "label": number; "cells": number[] }

// The rows whose columns light together, by their run's first item.
interface DrawState { "rows": Map<string, ValueRow[]> }

let api: typeof vscodeApi | undefined;
let active = MARGIN;
const NATIVE_KEY = "pane.native";
let native = ((): boolean => {
	try {
		return localStorage.getItem(NATIVE_KEY) === "true";
	} catch {
		return false;
	}
})();
let nativeFace: ReturnType<typeof installNativeFace> | undefined;
let declared: PaneViewDeclaration[] = [];
const anchored = new Map<string, Anchors>();
const drawing = new Map<string, number>();

async function placeAll(document: vscodeApi.TextDocument, ats: PaneAt[]): Promise<([number, number] | undefined)[]> {
	const vscode = api;
	const text = document.getText();
	const file = vscode.workspace.asRelativePath(document.uri, false);
	const last = Math.max(document.lineCount - 1, 0);
	const placed: ([number, number] | undefined)[] = ats.map((at) => ("lines" in at
		? [
				Math.min(Math.max(at.lines[0], 0), last),
				Math.min(Math.max(at.lines[1], at.lines[0], 0), last)
			]
		: undefined));
	const refs = ats.flatMap((at, index) => ("ref" in at
		? [
				{ "index": index, "ref": at.ref }
			]
		: []));

	if (refs.length > 0) {
		const answer = await annotations(vscode.commands).resolve(text, file, refs.map(({ ref }) => ref));
		const found = "value" in answer
			? answer.value
			: [];

		refs.forEach(({ index }, at) => {
			const candidate = found[at]?.status === "orphaned"
				? undefined
				: found[at]?.candidate;

			if (candidate?.start !== undefined && candidate.end !== undefined && (candidate.file === undefined || candidate.file === file)) {
				placed[index] = [document.positionAt(candidate.start).line, document.positionAt(Math.max(candidate.end - 1, candidate.start)).line];
			}
		});
	}

	const ran = new Map<string, { "index": number; "start": number; "end": number }[]>();

	ats.forEach((at, index) => {
		if ("ran" in at) {
			ran.set(at.ran.source, [
				...ran.get(at.ran.source) ?? [],
				{ "index": index, "start": at.ran.start, "end": at.ran.end }
			]);
		}
	});

	for (const [source, ranges] of ran) {
		const key = `${document.uri.toString()}\0${source}`;
		const anchors = anchored.get(key) ?? new Anchors(vscode, document.uri.path, source);

		anchored.set(key, anchors);

		const lines = await anchors.lines(text, ranges.map(({ start, end }) => [start, end]));

		ranges.forEach(({ index, start, end }, at) => {
			const line = lines[at];

			if (line !== undefined) {
				placed[index] = [
					line,
					Math.min(line + (source.slice(start, end).match(/\n/gu)?.length ?? 0), last)
				];
			}
		});
	}

	return placed;
}

async function run(command: PaneCommand, ...last: unknown[]): Promise<unknown> {
	return api?.commands.executeCommand(command.command, ...command.arguments ?? [], ...last);
}

function columnsOf(placed: Placed[]): Map<string, Columns> {
	const rows = placed.filter(({ item }) => "cells" in item.content).toSorted((left, right) => left.fromLine - right.fromLine);
	const widths = new Map<string, Columns>();
	let group: Placed[] = [];
	const close = (): void => {
		const label = Math.max(0, ...group.map(({ item }) => ("cells" in item.content
			? item.content.label?.length ?? 0
			: 0)));
		const cells: number[] = [];

		for (const { item } of group) {
			if ("cells" in item.content) {
				item.content.cells.forEach((cell, index) => {
					cells[index] = Math.max(cells[index] ?? 0, cell.text.length);
				});
			}
		}

		for (const { item } of group) {
			widths.set(item.id, { "run": group[0].item.id, "label": label, "cells": cells });
		}

		group = [];
	};

	for (const row of rows) {
		if (group.length > 0 && row.fromLine > group.at(-1).toLine + 1) {
			close();
		}

		group.push(row);
	}

	close();

	return widths;
}

function valueOf({ text, kind, title, command, picked }: PaneCell): Value {
	return {
		"text": text,
		"kind": kind,
		"hint": title,
		"picks": command !== undefined,
		"picked": picked
	};
}

function rowOf(item: PaneItem, line: number, columns: Columns | undefined, state: DrawState): ValueRow {
	const { content } = item;
	const row = valueRow({
		"label": "label" in content
			? content.label ?? ""
			: ""
	});

	row.dataset["line"] = String(line);

	if ("cells" in content) {
		const parts = {
			"lead": content.lead ?? [],
			"value": content.value === undefined
				? []
				: [content.value],
			"cells": content.cells
		};
		const together = columns?.run ?? item.id;

		row.lead = parts.lead.map(valueOf);
		row.value = parts.value.map(valueOf)[0];
		row.cells = parts.cells.map(valueOf);
		row.widths = { "label": columns?.label, "cells": columns?.cells };
		row.addEventListener("pick", function(event) {
			const { part, index } = (event as CustomEvent<Pick>).detail;

			void run(parts[part][index].command).catch(() => undefined);
		});
		state.rows.set(together, [
			...state.rows.get(together) ?? [],
			row
		]);
		row.addEventListener("column", function(event) {
			const { detail } = event as CustomEvent<number | null>;

			for (const each of state.rows.get(together) ?? []) {
				if (detail === null) {
					each.removeAttribute("lit");
				} else {
					each.setAttribute("lit", String(detail));
				}
			}
		});
	} else if ("input" in content) {
		const { input } = content;
		const field = Object.assign(document.createElement("wa-input"), {
			"className": "live-values-input",
			"size": "s",
			"value": input.value,
			"placeholder": input.placeholder ?? ""
		});

		field.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				// (what's typed stays when it's refused, and why is said under it)
				void run(input.submit, field.value ?? "").then(() => {
					field.hint = "";
				}, (error: unknown) => {
					field.hint = error instanceof Error
						? error.message
						: String(error);
				});
			}
		});
		row.append(field);
	}

	return row;
}

// An item's buttons: one clicked works until the item's drawn again, the others off, or says why it couldn't.
function actionsOf(item: PaneItem, element: HTMLElement): HTMLElement {
	const holder = Object.assign(document.createElement("div"), { "className": "wa-cluster wa-gap-2xs" });
	const failed = statusLine({ "variant": "danger" });
	const buttons = (item.actions ?? []).map(function(action) {
		const button = splitButton({
			"label": action.title,
			"hint": action.tooltip ?? action.title,
			"more": `${action.title}: for how long`,
			"disabled": action.disabled === true
		});

		button.ways = (action.more ?? []).map((way) => ({ "label": way.title, "hint": way.tooltip, "disabled": way.disabled }));
		button.addEventListener("choose", function(event) {
			const { detail } = event as CustomEvent<number>;
			const settle = (error?: unknown): void => {
				button.removeAttribute("loading");
				buttons.forEach(function(each, index) {
					each.toggleAttribute("disabled", item.actions[index].disabled === true);
				});

				if (error !== undefined) {
					failed.setAttribute("text", error instanceof Error
						? error.message
						: String(error));
					element.append(failed);
				}
			};

			failed.remove();

			for (const each of buttons) {
				each.toggleAttribute(each === button
					? "loading"
					: "disabled", true);
			}

			void run(action.more?.[detail] ?? action).then(() => {
				settle();
			}, settle);
		});

		return button;
	});

	holder.append(...buttons);

	return holder;
}

function renderItem(item: PaneItem, element: HTMLElement, line: number, columns: Columns | undefined, state: DrawState): (() => void) | undefined {
	const { content } = item;
	const acts = item.actions !== undefined && item.actions.length > 0;
	let dispose: (() => void) | undefined;

	element.classList.add("pane-item", ...item.tone === undefined
		? []
		: ["toned", TONE_VARIANTS[item.tone]]);
	element.dataset["item"] = item.id;

	if ("markdown" in content) {
		const rendered = renderMarkdown(content.markdown);

		element.append(rendered.element);
		({ dispose } = rendered);
	} else {
		const row = rowOf(item, line, columns, state);

		element.append(row);
		// (the cursor's line shows its values whole)
		element.addEventListener("lit", function(event) {
			row.toggleAttribute("open", (event as CustomEvent<boolean>).detail);
		});
	}

	if (acts) {
		const actions = actionsOf(item, element);
		const row = element.querySelector("value-row");

		if ("cells" in content) {
			if (item.tone === undefined) {
				actions.slot = "actions";
			}

			row.append(actions);
		} else {
			element.append(actions);
		}
	}

	return dispose;
}

function renderGroup(group: PaneGroup, element: HTMLElement): void {
	const said = [
		{ "text": group.label, "className": "wa-color-text-normal wa-text-truncate" },
		{ "text": group.detail ?? "", "className": "" },
		{
			"text": group.state === undefined
				? ""
				: group.stateText ?? STATE_TEXT[group.state],
			"className": `${variantText().className} ${STATE_VARIANTS[group.state] ?? ""}`
		}
	];

	element.classList.add("wa-cluster", "wa-flex-nowrap", "wa-gap-xs");
	element.append(...said.filter(({ text }) => text !== "").map(({ text, className }) => Object.assign(document.createElement("span"), { "className": className, "textContent": text })));

	if (group.title !== undefined) {
		element.title = group.title;
	}
}

async function contentOf(view: string, uri: string): Promise<PaneContent[]> {
	const providers = [
		view,
		...declared.filter((each) => each.into === view).map((each) => each.id)
	];
	const answers = await Promise.all(providers.map(async (id) => Promise.resolve(api?.commands.executeCommand<PaneContent | undefined>(`${id}.paneView`, uri)).catch(() => undefined)));

	return answers.filter((answer): answer is PaneContent => answer !== undefined && answer !== null && Array.isArray(answer.items));
}

async function othersHave(uri: string): Promise<boolean> {
	const contents = await Promise.all(tabs().filter(({ id }) => id !== active).map(async ({ id }) => contentOf(id, uri)));

	return contents.some((content) => content.length > 0);
}

async function draw(uri: string): Promise<void> {
	const file = api?.workspace.textDocuments.find((each) => each.uri.toString() === uri);
	const token = (drawing.get(uri) ?? 0) + 1;

	drawing.set(uri, token);

	if (file === undefined) {
		return;
	}

	const contents = await contentOf(active, uri);

	if (contents.length === 0) {
		// (with nothing in the Margin, its tabs are there still if another has something: how that one's found)
		const stays = !native && (active !== MARGIN || await othersHave(uri));

		if (drawing.get(uri) === token) {
			nativeFace?.show(uri, undefined);
			showPane(uri, stays
				? []
				: undefined, () => undefined);
		}

		return;
	}

	const items = contents.flatMap((content) => content.items);
	const groups = contents.flatMap((content) => content.groups ?? []);
	const marks = contents.flatMap((content) => content.marks ?? []);
	const runs = contents.find((content) => content.runs !== undefined)?.runs ?? [];
	const path = contents.find((content) => content.path !== undefined)?.path;
	const places = await placeAll(file, [
		...items.map((item) => item.at),
		...groups.map((group) => group.at),
		...marks.map((mark) => mark.at),
		...path?.at ?? []
	]);

	if (drawing.get(uri) !== token) {
		return;
	}

	const placed = items.flatMap((item, index): Placed[] => (places[index] === undefined
		? []
		: [
				{ "item": item, "fromLine": places[index][0], "toLine": places[index][1] }
			]));
	const placedGroups = groups.flatMap((group, index) => {
		const at = places[items.length + index];

		return at === undefined
			? []
			: [
					{ "group": group, "fromLine": at[0], "toLine": at[1] }
				];
	});
	const frameMarks = marks.flatMap((mark, index): FrameMark[] => {
		const at = places[items.length + groups.length + index];

		return at === undefined
			? []
			: [
					{
						"line": at[0],
						"kind": MARK_CLASSES[mark.kind] ?? mark.kind,
						...mark.title === undefined
							? {}
							: { "title": mark.title }
					}
				];
	});
	const columns = columnsOf(placed);
	// A content's blocks are one entry, down all its lines, with its groups drawn as what holds them.
	const stacks = contents.flatMap(function(content, index) {
		const blocks = hasBlocks(content)
			? blocksOf(placed.filter(({ item }) => content.items.includes(item)), placedGroups.filter(({ group }) => content.groups?.includes(group) === true))
			: [];

		return blocks.length === 0
			? []
			: [
					{
						"id": `blocks:${String(index)}`,
						"fromLine": blocks[0].from,
						"toLine": Math.max(...blocks.map(({ to }) => to)),
						"keeps": true as const,
						"content": content,
						"blocks": blocks
					}
				];
	});
	const byId = new Map(placed.map((each) => [`item:${each.item.id}`, each]));
	const groupsById = new Map(placedGroups.map((each) => [`group:${each.group.id}`, each.group]));
	const state: DrawState = {
		"rows": new Map()
	};
	const render = (entry: PaneEntry, element: HTMLElement): (() => void) | void => {
		const each = byId.get(entry.id);

		if (each !== undefined) {
			return renderItem(each.item, element, each.fromLine, columns.get(each.item.id), state);
		}

		const blocks = stacks.find(({ id }) => id === entry.id);

		if (blocks !== undefined) {
			renderBlocks({ "blocks": blocks.blocks, "content": blocks.content, "run": run, "redraw": () => { void draw(uri); } }, element);
		}

		const group = groupsById.get(entry.id);

		if (group !== undefined) {
			renderGroup(group, element);
		}

		return undefined;
	};

	if (native) {
		const nativeDrawing: NativeDrawing = {
			"items": placed,
			"groups": placedGroups,
			"marks": marks.flatMap((mark, index) => {
				const at = places[items.length + groups.length + index];

				return at === undefined
					? []
					: [
							{
								"line": at[0],
								"kind": mark.kind,
								...mark.title === undefined
									? {}
									: { "title": mark.title }
							}
						];
			})
		};

		nativeFace?.show(uri, nativeDrawing);
		showPane(uri, undefined);

		return;
	}

	nativeFace?.show(uri, undefined);
	showPane(uri, [
		...stacks.map(({ id, fromLine, toLine, keeps }) => ({ "id": id, "fromLine": fromLine, "toLine": toLine, "keeps": keeps })),
		...placed.filter(({ item }) => !("block" in item.content)).map(({ item, fromLine, toLine }) => ({ "id": `item:${item.id}`, "fromLine": fromLine, "toLine": toLine }))
	], render, frameMarks, placedGroups.filter(({ group }) => !stacks.some(({ content }) => content.groups?.includes(group) === true)).map(({ group, fromLine, toLine }) => ({ "id": `group:${group.id}`, "fromLine": fromLine, "toLine": toLine })));
	showPaneRuns(uri, runs.map((run) => ({
		"id": run.id,
		"title": run.title,
		...run.state === undefined
			? {}
			: { "state": run.state },
		...run.picked === undefined
			? {}
			: { "picked": run.picked }
	})), (id) => {
		const command = runs.find((run) => run.id === id)?.command;

		if (command !== undefined) {
			void Promise.resolve(api?.commands.executeCommand(command.command, ...command.arguments ?? [])).catch(() => undefined);
		}
	});

	if (path !== undefined) {
		const from = items.length + groups.length + marks.length;
		const lines = path.at.flatMap((_, index) => (places[from + index] === undefined
			? []
			: [places[from + index][0]])).filter((line, index, all) => index === 0 || line !== all[index - 1]);

		rollPaneBall(uri, path.id, lines, path.live === true);
	}
}

function shownFiles(): string[] {
	return [
		...new Set((api?.window.visibleTextEditors ?? []).filter((editor) => editor.document.uri.scheme === "file").map((editor) => editor.document.uri.toString()))
	];
}

function tabs(): PaneView[] {
	const own = declared.filter((view) => view.into === undefined);

	return [
		...own.filter((view) => view.id === MARGIN),
		...own.filter((view) => view.id !== MARGIN)
	].map((view) => ({
		"id": view.id,
		"label": view.label ?? view.id,
		...view.title === undefined
			? {}
			: { "title": view.title }
	}));
}

function choose(id: string): void {
	active = id;
	showStrip();

	for (const uri of shownFiles()) {
		void draw(uri);
	}
}

function showStrip(): void {
	showPaneViews(tabs(), active, choose);
}

function refreshView(view: string, uri?: string): void {
	// (another tab's too while the Margin's shown: whether the tabs are there can turn on it)
	if (view !== active && !declared.some((each) => each.id === view && (each.into === active || (each.into === undefined && active === MARGIN)))) {
		return;
	}

	for (const each of uri === undefined
		? shownFiles()
		: [uri]) {
		void draw(each);
	}
}

export function installPaneViews(vscode: typeof vscodeApi): vscodeApi.Disposable[] {
	api = vscode;
	marginStyles();
	paneViewsStyles();

	const read = async (): Promise<void> => {
		declared = (await extensionContributions("paneViews")).flatMap(({ value }) => (Array.isArray(value)
			? value.filter((view): view is PaneViewDeclaration => typeof view?.id === "string")
			: []));
		showStrip();

		for (const uri of shownFiles()) {
			void draw(uri);
		}
	};

	const changed = new Map<string, ReturnType<typeof setTimeout>>();
	const redrawLater = (uri: string): void => {
		clearTimeout(changed.get(uri));
		changed.set(uri, setTimeout(() => {
			changed.delete(uri);
			void draw(uri);
		}, 300));
	};

	showStrip();
	void read();
	void onExtensionsChanged(() => {
		void read();
	});
	nativeFace = installNativeFace(vscode);

	return [
		...nativeFace.disposables,
		vscode.commands.registerCommand("editor.pane.toggleNative", () => {
			native = !native;

			try {
				localStorage.setItem(NATIVE_KEY, String(native));
			} catch { /* no storage: just this session */ }

			for (const uri of shownFiles()) {
				void draw(uri);
			}

			return native;
		}),
		vscode.commands.registerCommand("editor.pane.chooseView", async (id?: unknown) => {
			const picked = typeof id === "string"
				? id
				: (await vscode.window.showQuickPick(tabs().filter((view) => view.disabled !== true).map((view) => ({
						"label": view.label,
						...view.title === undefined
							? {}
							: { "detail": view.title },
						"id": view.id,
						...view.id === active
							? { "description": "shown" }
							: {}
					}))))?.id;

			if (picked !== undefined) {
				choose(picked);
			}

			return active;
		}),
		vscode.commands.registerCommand("editor.pane.refresh", (view: unknown, uri?: unknown) => {
			if (typeof view === "string") {
				refreshView(view, typeof uri === "string"
					? uri
					: undefined);
			}
		}),
		vscode.window.onDidChangeVisibleTextEditors(() => {
			for (const uri of shownFiles()) {
				void draw(uri);
			}
		}),
		vscode.workspace.onDidChangeTextDocument(({ document }) => {
			if (shownFiles().includes(document.uri.toString())) {
				redrawLater(document.uri.toString());
			}
		})
	];
}
