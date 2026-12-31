import type { Block, Drop, Entry } from "./block-stack";
import { blockStack, moved } from "./block-stack";
import "theme/page";

const library: Entry[] = [
	{ "id": "pour", "icon": "arrow-down", "title": "Pour the water" },
	{ "id": "wait", "icon": "hourglass", "title": "Wait" },
	{ "id": "say", "title": "Say", "hint": "Tells whoever's making it something" }
];

const when = (blocks: Block[]): Block[] => [
	{ "id": "tea", "sentence": ["Making tea"], "fixed": true, "blocks": blocks }
];

const boiled: Block = {
	"id": "boiled",
	"icon": "search",
	"variant": "warning",
	"sentence": ["If the", { "text": "kettle", "choices": [{ "label": "kettle" }, { "label": "pan" }] }, "has boiled"],
	"blocks": [
		{ "id": "steep", "icon": "hourglass", "variant": "brand", "sentence": ["Wait", { "text": "3", "input": { "value": "3" } }, "minutes"] },
		{ "id": "milk", "icon": "arrow-down", "variant": "brand", "sentence": ["Add the milk"] }
	]
};

const steps: Block[] = when([
	{ "id": "fill", "icon": "play", "variant": "success", "sentence": ["Fill the kettle"] },
	boiled,
	{ "id": "drink", "variant": "brand", "sentence": ["Drink it"] }
]);

// Whoever has the blocks does what's asked and gives them back, here at once.
function kept(blocks: Block[], options = {}) {
	let count = 0;
	const stack = blockStack({
		"label": "Making tea",
		"onBlockDrop": function(event) {
			const { detail } = event as CustomEvent<Drop>;
			const entry = library.find(({ id }) => id === detail.entry);

			count += 1;
			stack.blocks = moved(stack.blocks, detail, entry === undefined
				? undefined
				: { "id": `${entry.id}-${String(count)}`, "icon": entry.icon, "variant": "brand", "sentence": [entry.title] });
		},
		"onBlockFill": function() {
			stack.blocks = [...stack.blocks];
		},
		...options
	});

	stack.library = library;
	stack.blocks = blocks;

	return stack;
}

// Level with lines beside it, the third of them twice as tall.
function level() {
	const stack = kept(when([
		{ "id": "fill", "variant": "success", "sentence": ["Fill the kettle"], "from": 1, "to": 1 },
		{ ...boiled, "from": 3, "to": 6, "blocks": boiled.blocks.map((block, index) => ({ ...block, "from": 4 + index, "to": 4 + index })) }
	]).map((block) => ({ ...block, "from": 0, "to": 7 })));

	stack.layOut((row) => row * 32 + (row > 2
		? 32
		: 0));

	return stack;
}

export const examples = {
	"Blocks to put together": () => kept(steps),
	"One that holds nothing yet": () => kept(when([])),
	"One that needs something": () => kept(when([
		{ "id": "pour", "icon": "arrow-down", "variant": "brand", "sentence": ["Pour", { "text": "something", "choices": [{ "label": "the water" }] }], "needs": "Nothing here says what to pour." }
	])),
	"What's dropped is being done": () => kept(steps, { "onBlockDrop": () => undefined }),
	"What's dropped is refused": function() {
		const stack = kept(steps, {
			"onBlockDrop": () => { stack.refuse("The kettle's in use."); },
			"onBlockFill": () => { stack.refuse("There's no pan."); }
		});

		return stack;
	},
	"Locked": () => kept(steps, { "locked": true }),
	"Level with lines beside it": level
};
