import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { PreviewStyles, Shows } from "../shell/preview-styles";
import type { OwnExtension } from "./extensions";
import type { Kind, Removal, Removals } from "./saves/removals";
import type { Part } from "./saves/unneeded";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { createRpcClient } from "@brianjenkins94/hub";
import { declarationsOf } from "../shared/css-declarations";
import { under } from "./programs/doing";
import { countOf } from "./saves/removals";
import { leftAs } from "./saves/unneeded";

const COMMAND = "editor.styles.needed";

// (the browser asks the person first)
const START_MS = 120_000;
const TRY_MS = 15_000;

// What no picture shows, whatever it does.
const UNSEEN = /^(?:animation|cursor|pointer-events|scroll-behavior|touch-action|transition|(?:-webkit-)?user-select|will-change)/u;

export const stylesNeededExtension: OwnExtension = {
	"name": "styles-needed",
	"contributes": {
		"commands": [
			{
				"command": COMMAND,
				"title": "What This Stylesheet Could Do Without",
				"category": "Preview",
				"enablement": "editorLangId == css"
			}
		]
	}
};

const UNSHOWN: Kind = {
	"other": "unshown",
	"otherSays": "it's needed, where this page doesn't show it",
	"others": (count) => `${countOf(count, "style")} here ${count === 1
		? "is"
		: "are"} for what the preview didn't show.`,
	"unsaid": (count) => `The preview looks the same without ${countOf(count, "style")}`
};

const blank = (text: string, from: number, to: number): string => text.slice(0, from) + text.slice(from, to).replaceAll(/[^\n]/gu, " ") + text.slice(to);

// Which of a stylesheet's declarations the page in the preview looks the same without (F-231), each tried in turn, and one
// that changes nothing left out while the rest are.
export function installStylesNeeded(vscode: typeof vscodeApi, hub: Hub, removals: Removals, parent: Logger): void {
	const rpc = createRpcClient(hub);
	const ask = async (asked: PreviewStyles, ms: number): Promise<unknown> => rpc.request("preview.styles", asked, { "timeoutMs": ms });

	async function look(document: vscodeApi.TextDocument, far: (done: number, of: number) => void, signal: AbortSignal): Promise<string> {
		const file = vscode.workspace.asRelativePath(document.uri, false);
		const source = document.getText();
		const lines = source.split("\n");
		const declarations = declarationsOf(source);
		const placeOf = (offset: number): [number, number] => {
			const { line, character } = document.positionAt(offset);

			return [line, character];
		};

		const partOf = ([from, to]: [number, number]): Part => ({
			"start": placeOf(from),
			"end": placeOf(to)
		});
		const idle = new Map<number, (typeof declarations)[number][]>();
		let [shown, unshown, text] = [0, 0, source];

		await ask({ "call": "start", "path": document.uri.path, "text": source }, START_MS);

		try {
			for (const [at, declaration] of declarations.entries()) {
				const { from, to, name, selector, within, rule } = declaration;

				signal.throwIfAborted();
				far(at, declarations.length);

				if (UNSEEN.test(name) || await removals.left(leftAs(lines, partOf([from, to])))) {
					unshown += 1;

					continue;
				}

				const without = blank(text, from, to);
				const shows = await ask({
					"call": "try",
					"text": without,
					"selector": selector,
					"within": within
				}, TRY_MS) as Shows;

				if (shows === "nothing") {
					text = without;
					idle.set(rule[0], [
						...idle.get(rule[0]) ?? [],
						declaration
					]);
				} else if (shows === "shows") {
					shown += 1;
				} else {
					unshown += 1;
				}
			}
		} finally {
			await ask({ "call": "end" }, TRY_MS);
		}

		if (document.getText() === source) {
			removals.suggest(document.uri, [
				...idle.values()
			].map((each): Removal => {
				const [{ rule, selector }] = each;
				const what = each.map((one) => `\`${one.text}\``).join(", ");

				return {
					// (a rule left with nothing in it goes whole)
					"parts": declarations.filter((one) => one.rule[0] === rule[0]).length === each.length
						? [
								partOf(rule)
							]
						: each.map(({ from, to }) => partOf([from, to])),
					"kind": UNSHOWN,
					"says": `The preview looks the same without ${what}.`,
					"asks": `${file}:${String(placeOf(each[0].from)[0] + 1)}: a page that uses it looks the same without ${what}, on ${selector}. Is that because nothing needs it, or because it's for a state, a size or a page that wasn't shown?`
				};
			}));
		}

		return `${file}: the preview shows ${String(shown)} of its ${countOf(declarations.length, "style")}, looks the same without ${String(declarations.length - shown - unshown)}, and doesn't show ${String(unshown)}.`;
	}

	vscode.commands.registerCommand(COMMAND, async function() {
		const document = vscode.window.activeTextEditor?.document;

		if (document?.languageId !== "css") {
			void vscode.window.showWarningMessage("Open the stylesheet first, with a page that uses it in a preview.");

			return;
		}

		using span = parent.span("editor.workbench.styles-needed.look", { "path": document.uri.path });

		try {
			void vscode.window.showInformationMessage(await under(`What ${vscode.workspace.asRelativePath(document.uri, false)} could do without`, async (far, signal) => look(document, far, signal), { "stops": true }));
		} catch (error) {
			if ((error as Error).name !== "AbortError") {
				span.error("a stylesheet couldn't be tried", {
					"error": failureText(error)
				});
				void vscode.window.showWarningMessage(failureText(error));
			}
		}
	});
}
