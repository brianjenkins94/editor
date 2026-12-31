import type { Block, BlockStack, Drop, Fill } from "@brianjenkins94/block-stack";
import type { PaneCommand, PaneContent, PaneGroup, PaneItem } from "@brianjenkins94/editor-api/pane";
import type { PaneLines } from "@brianjenkins94/monaco-vscode-api/main";
import { blockStack } from "@brianjenkins94/block-stack";

const VARIANTS = { "event": "success", "question": "warning", "action": "brand", "code": "neutral" } as const;

type Placed<Of> = Of & { "fromLine": number; "toLine": number };

// A content's blocks, and what's done when one's moved or filled.
export interface PaneBlocks {
	"blocks": Block[];
	"content": PaneContent;
	"run": (command: PaneCommand, ...last: unknown[]) => Promise<unknown>;
	"redraw": () => void;
}

const showing = new WeakMap<BlockStack, PaneBlocks>();

export function hasBlocks({ items, library }: PaneContent): boolean {
	return library !== undefined || items.some(({ content }) => "block" in content);
}

// Its groups, and in each the blocks it holds. One whose holder isn't in the code now isn't shown.
export function blocksOf(items: Placed<{ "item": PaneItem }>[], groups: Placed<{ "group": PaneGroup }>[]): Block[] {
	const heldBy = (id: string | undefined): Block[] => items.flatMap(function({ fromLine, item, toLine }) {
		if (item.in !== id || !("block" in item.content)) {
			return [];
		}

		const { holds, icon, kind, needs, sentence, title } = item.content.block;

		return [
			{
				"id": item.id,
				"icon": icon,
				"variant": VARIANTS[kind ?? "code"],
				"sentence": sentence.map((part) => (typeof part === "string"
					? part
					: {
							"text": part.text,
							"choices": part.choices?.map((choice) => ({ "label": choice.title, "hint": choice.tooltip })),
							"input": part.input
						})),
				"hint": title,
				"needs": needs,
				"from": fromLine,
				"to": toLine,
				...holds === true && { "blocks": heldBy(item.id) }
			}
		];
	});

	return [
		...groups.map(({ fromLine, group, toLine }) => ({
			"id": group.id,
			"sentence": [group.label],
			"hint": group.title,
			"fixed": true,
			"from": fromLine,
			"to": toLine,
			"blocks": heldBy(group.id)
		})),
		...heldBy(undefined)
	].sort((one, other) => one.from - other.from);
}

function made(): BlockStack {
	// (it's shown as done until the code's asked about again, or the command says why it couldn't be)
	const run = async (command: PaneCommand | undefined, ...last: unknown[]) => {
		const { redraw, run: runs } = showing.get(stack);

		try {
			await runs(command, ...last);
			redraw();
		} catch (error) {
			stack.refuse(error instanceof Error
				? error.message
				: String(error));
		}
	};
	const stack = blockStack({
		"onBlockDrop": function(event) {
			void run(showing.get(stack).content.drop, (event as CustomEvent<Drop>).detail);
		},
		"onBlockFill": function(event) {
			const { blank, block, choice, text } = (event as CustomEvent<Fill>).detail;
			const content = showing.get(stack).content.items.find(({ id }) => id === block)?.content;
			const part = "block" in content
				? content.block.sentence[blank]
				: undefined;

			if (typeof part === "object") {
				void (choice === undefined
					? run(part.input.submit, text)
					: run(part.choices[choice]));
			}
		}
	});

	return stack;
}

// Into the pane's own element for them, which is the same from one draw to the next, and so is the stack in it.
export function renderBlocks(shown: PaneBlocks, element: HTMLElement): void {
	let stack = element.querySelector("block-stack");

	if (stack === null) {
		const first = made();

		stack = first;
		element.classList.add("pane-item");
		element.append(first);
		element.addEventListener("lines", function(event) {
			const { above, topOf } = (event as CustomEvent<PaneLines>).detail;

			first.layOut(topOf, above);
		});
	}

	const { drop, library = [] } = shown.content;

	showing.set(stack, shown);
	stack.toggleAttribute("locked", drop === undefined);
	stack.library = library.map(({ icon, id, title, tooltip }) => ({ "id": id, "icon": icon, "title": title, "hint": tooltip }));
	stack.blocks = shown.blocks;
}
