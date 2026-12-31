export interface Blank {
	"text": string;
	// What it can be instead, from a menu; or with `input`, anything typed.
	"choices"?: { "label": string; "hint"?: string }[];
	"input"?: { "value": string; "placeholder"?: string };
}

export interface Block {
	"id": string;
	"icon"?: string;
	"variant"?: "brand" | "danger" | "neutral" | "success" | "warning";
	"sentence": (Blank | string)[];
	"hint"?: string;
	// What's still missing from it, if anything is.
	"needs"?: string;
	// It stays where it is, whatever's dropped in it.
	"fixed"?: boolean;
	// With none, it holds nothing; empty, it could.
	"blocks"?: Block[];
	// The rows it's level with, both its own, for a stack beside something else (`layOut`).
	"from"?: number;
	"to"?: number;
}

export interface Entry {
	"id": string;
	"icon"?: string;
	"title": string;
	"hint"?: string;
}

// `block` one that's there, or `entry` one of the library's; into what, before which of the blocks it holds now. With no
// `into`, the block's taken out.
export interface Drop {
	"block"?: string;
	"entry"?: string;
	"into"?: string;
	"index"?: number;
}

export interface Place {
	"into": string;
	"index": number;
}

export function findBlock(blocks: Block[], id: string): Block | undefined {
	for (const block of blocks) {
		const found = block.id === id
			? block
			: findBlock(block.blocks ?? [], id);

		if (found !== undefined) {
			return found;
		}
	}

	return undefined;
}

// Every place a block can go, from the first down, but for those inside `id` itself.
export function placesIn(blocks: Block[], id?: string): Place[] {
	return blocks.flatMap(function(holder) {
		if (holder.id === id) {
			return [];
		}

		const held = holder.blocks;

		return held === undefined
			? []
			: [
					...held.flatMap((block, index) => [
						{ "into": holder.id, "index": index },
						...placesIn([block], id)
					]),
					{ "into": holder.id, "index": held.length }
				];
	});
}

// The blocks as they are once `drop` is done, `added` the one that a library's entry makes. What they're level with moves
// as its lines would: down by as many as come in above it, and up by as many as go.
export function moved(blocks: Block[], drop: Drop, added?: Block): Block[] {
	const taken = drop.block === undefined
		? undefined
		: findBlock(blocks, drop.block);
	const holder = drop.into === undefined
		? undefined
		: findBlock(blocks, drop.into);
	const held = holder?.blocks ?? [];
	const at = drop.index ?? held.length;
	const rows = taken?.from === undefined
		? 1
		: taken.to - taken.from + 1;
	const into = holder === undefined
		? Number.POSITIVE_INFINITY
		: held[at]?.from ?? (held.at(-1)?.to ?? holder.from) + 1;
	const gone = taken?.to ?? Number.POSITIVE_INFINITY;
	const shifted = (row: number) => row + (row >= into ? rows : 0) - (row > gone ? rows : 0);
	const by = (block: Block, offset: number): Block => ({
		...block,
		...block.from !== undefined && { "from": block.from + offset, "to": block.to + offset },
		...block.blocks !== undefined && { "blocks": block.blocks.map((each) => by(each, offset)) }
	});
	const start = into > gone
		? into - rows
		: into;
	const piece = taken ?? added;
	const put = holder === undefined || piece === undefined
		? []
		: [
				taken?.from === undefined
					? { ...piece, ...holder.from !== undefined && { "from": start, "to": start } }
					: by(taken, start - taken.from)
			];
	const rebuilt = (list: Block[], within?: Block): Block[] => {
		const here = within !== undefined && within === holder;

		return [
			...list.flatMap((block, index) => [
				...here && index === at ? put : [],
				...block === taken ? [] : [again(block)]
			]),
			...here && at >= list.length ? put : []
		];
	};
	const again = (block: Block): Block => {
		const inside = block.blocks === undefined
			? undefined
			: rebuilt(block.blocks, block);

		return {
			...block,
			...inside !== undefined && { "blocks": inside },
			...block.from !== undefined && {
				"from": shifted(block.from),
				"to": Math.max(shifted(block.to), inside?.at(-1)?.to ?? 0)
			}
		};
	};

	return rebuilt(blocks);
}
