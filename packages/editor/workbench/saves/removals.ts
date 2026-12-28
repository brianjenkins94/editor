import type { PaneContent, PaneItem } from "@brianjenkins94/editor-api/pane";
import type { Hub } from "@brianjenkins94/hub";
import type { Answer } from "@brianjenkins94/util/jobs";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "../extensions";
import type { Part } from "./unneeded";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import { createRpcClient } from "@brianjenkins94/hub";
import { blobOid } from "../../shared/blob-oid";
import { does } from "../programs/doing";
import { askAgent } from "./agent-ask";
import { leftAs } from "./unneeded";

const VIEW = "removals";

// (what the person left in, by what it is)
const LEFT = "editor.saves.left";

const UNNEEDED = "unneeded";

// What there is to say of the ones that aren't unneeded: the agent's other answer, and how many have it or have none yet.
export interface Kind { "other": string; "otherSays": string; "others": (count: number) => string; "unsaid": (count: number) => string }

// Something that made no difference gone, what's said of it, and what the agent is asked.
export interface Removal { "parts": Part[]; "kind": Kind; "says": string; "asks": string }

export interface Removals {
	"suggest": (uri: vscodeApi.Uri, found: Removal[]) => void;
	// (whether the person left it in, as leftAs says it)
	"left": (asked: string) => Promise<boolean>;
}

export const removalsExtension: OwnExtension = {
	"name": "removals",
	"contributes": {
		"paneViews": [
			{ "id": VIEW, "into": "margin" }
		]
	} as OwnExtension["contributes"]
};

const leftIn = (): string[] => JSON.parse(localStorage.getItem(LEFT) ?? "[]") as string[];

export function countOf(count: number, noun: string): string {
	return `${String(count)} ${noun}${count === 1
		? ""
		: "s"}`;
}

export function linesOf(parts: Part[]): string {
	return `line${parts.length === 1
		? ""
		: "s"} ${parts.map(({ start }) => start[0] + 1).toSorted((one, other) => one - other).join(", ")}`;
}

// A part's lines whole, where nothing else is on them, or only what it's written in.
function rangeOf(vscode: typeof vscodeApi, document: vscodeApi.TextDocument, { start, end }: Part): vscodeApi.Range {
	const first = document.lineAt(start[0]);
	const last = document.lineAt(end[0]);

	return first.firstNonWhitespaceCharacterIndex === start[1] && last.text.slice(end[1]).trim() === ""
		? new vscode.Range(first.range.start, last.rangeIncludingLineBreak.end)
		: new vscode.Range(start[0], start[1], end[0], end[1]);
}

function answerText({ otherSays }: Kind, { answer, why }: Answer): string {
	const says = `Your agent says ${answer === UNNEEDED
		? "it's unneeded"
		: otherSays}`;

	return why === undefined
		? `${says}.`
		: `${says}: ${why.replaceAll(/\s+/gu, " ").replaceAll(/[\\`*_{}[\]()#!~<>|&]/gu, "\\$&")}`;
}

function itemOf(uri: string, index: number, { parts, kind, says }: Removal, judged: Answer | undefined): PaneItem {
	const [first] = parts;

	return {
		"id": `removals:${String(index)}`,
		"at": {
			"lines": [first.start[0], first.end[0]]
		},
		"content": {
			"markdown": judged === undefined
				? says
				: `${says} ${answerText(kind, judged)}`
		},
		"actions": [
			{
				"title": "Take out",
				"command": "editor.removals.take",
				"arguments": [uri, index],
				"tooltip": "Delete it. Undo puts it back"
			},
			{
				"title": "Leave",
				"command": "editor.removals.leave",
				"arguments": [uri, index],
				"tooltip": "Not suggested again until the code it's in changes"
			}
		],
		"tone": "info"
	};
}

// What isn't suggested: what the agent says is needed, and what it hasn't said anything of.
function restOf(uri: string, { others, unsaid }: Kind, needed: number, waiting: number): PaneItem {
	return {
		"id": "removals:rest",
		"at": {
			"lines": [0, 0]
		},
		"content": {
			"markdown": [
				...needed === 0
					? []
					: [
							others(needed)
						],
				...waiting === 0
					? []
					: [`${unsaid(waiting)}: your agent hasn't said whether anything needs ${waiting === 1
							? "it"
							: "them"}.`]
			].join(" ")
		},
		"actions": [
			{
				"title": "Show",
				"command": "editor.removals.show",
				"arguments": [uri],
				"tooltip": "Show each beside its lines"
			}
		],
		"tone": "info"
	};
}

// What a file could do without, found by trying (a save's statements, F-227, or a page's styles, F-231). What the person's
// agent says is unneeded is a suggestion in the Margin, to take or leave; the rest is counted, and shown when asked for. An
// edit drops them all.
export function installRemovals(vscode: typeof vscodeApi, hub: Hub, parent: Logger): Removals {
	const rpc = createRpcClient(hub);
	const suggested = new Map<string, Removal[]>();
	const asking = new Map<Removal, AbortController>();
	const judged = new Map<Removal, Answer>();
	// (the files whose rest the person asked to see)
	const shown = new Set<string>();
	// (by what was asked about, so what's found again as the file is saved isn't asked again)
	const answers = new Map<string, Answer>();

	const documentOf = (uri: string): vscodeApi.TextDocument | undefined => vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri);
	const isUnneeded = (each: Removal): boolean => judged.get(each)?.answer === UNNEEDED;

	function told(uri: vscodeApi.Uri): void {
		const unneeded = (suggested.get(uri.toString()) ?? []).filter(isUnneeded);

		void refreshPane(vscode.commands, VIEW, uri.toString());
		does(`removals:${uri.path}`, unneeded.length === 0
			? undefined
			: {
					"title": `${vscode.workspace.asRelativePath(uri, false)}: ${countOf(unneeded.length, "suggestion")}`,
					"state": "yours",
					"says": "take out or leave, in the Margin",
					"opens": { "path": uri.path, "line": unneeded[0].parts[0].start[0] }
				});
	}

	async function ask(uri: vscodeApi.Uri, each: Removal, lines: string[], signal: AbortSignal): Promise<void> {
		const about = await blobOid(each.parts.map((part) => leftAs(lines, part)).join("\n"));

		try {
			const answer = answers.get(about) ?? await askAgent(hub, rpc, {
				"text": `${each.asks} Your answer is shown beside it, for the person to decide: change nothing for it.`,
				"choices": [UNNEEDED, each.kind.other]
			}, signal);

			signal.throwIfAborted();
			answers.set(about, answer);
			judged.set(each, answer);
			told(uri);
		} catch (error) {
			if (!signal.aborted) {
				parent.error("an agent couldn't be asked", {
					"error": failureText(error)
				});
			}
		}
	}

	function suggest(uri: vscodeApi.Uri, found: Removal[]): void {
		const before = suggested.get(uri.toString()) ?? [];

		for (const each of before) {
			if (!found.includes(each)) {
				asking.get(each)?.abort();
				asking.delete(each);
				judged.delete(each);
			}
		}

		const lines = documentOf(uri.toString())?.getText().split("\n");

		for (const each of found) {
			if (!asking.has(each) && lines !== undefined) {
				const over = new AbortController();

				asking.set(each, over);
				void ask(uri, each, lines, over.signal);
			}
		}

		suggested.set(uri.toString(), found);

		if (found.length + before.length > 0) {
			told(uri);
		}
	}

	vscode.commands.registerCommand(`${VIEW}.paneView`, function(uri: string): PaneContent | undefined {
		const found = suggested.get(uri) ?? [];

		if (found.length === 0) {
			return undefined;
		}

		const hidden = shown.has(uri)
			? []
			: found.filter((each) => !isUnneeded(each));
		const needed = hidden.filter((each) => judged.has(each)).length;

		return {
			"items": [
				...hidden.length === 0
					? []
					: [
							restOf(uri, hidden[0].kind, needed, hidden.length - needed)
						],
				...found.map((each, index) => itemOf(uri, index, each, judged.get(each))).filter((_item, index) => !hidden.includes(found[index]))
			]
		};
	});
	vscode.commands.registerCommand("editor.removals.show", async function(uri: string) {
		shown.add(uri);
		await refreshPane(vscode.commands, VIEW, uri);
	});
	vscode.commands.registerCommand("editor.removals.take", async function(uri: string, index: number) {
		const document = documentOf(uri);
		const edit = new vscode.WorkspaceEdit();

		for (const part of suggested.get(uri)[index].parts) {
			edit.delete(document.uri, rangeOf(vscode, document, part));
		}

		await vscode.workspace.applyEdit(edit);
	});
	vscode.commands.registerCommand("editor.removals.leave", async function(uri: string, index: number) {
		const document = documentOf(uri);
		const found = suggested.get(uri);
		const lines = document.getText().split("\n");
		const asked = await Promise.all(found[index].parts.map(async (part) => blobOid(leftAs(lines, part))));

		localStorage.setItem(LEFT, JSON.stringify([
			...new Set([
				...leftIn(),
				...asked
			])
		]));
		suggest(document.uri, found.filter((_each, at) => at !== index));
	});

	vscode.workspace.onDidChangeTextDocument(function({ document, contentChanges }) {
		if (contentChanges.length > 0) {
			suggest(document.uri, []);
		}
	});

	return {
		"suggest": suggest,
		"left": async (asked) => leftIn().includes(await blobOid(asked))
	};
}
