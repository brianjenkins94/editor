// A span's id is its Merkle hash from the parse (cstSpans): its type over its text or its children's hashes, without
// trivia. It depends only on the span's own subtree, so it survives a move to another file and edits elsewhere, and two
// peers derive it alike with no coordination or history. Editing the span itself changes it, and the annotation on it
// orphans: that's the signal to review a semantic change.
//
// Identical subtrees collide, so a hash that occurs more than once is told apart by the nearest unique span before it,
// `<hash>#<that span's hash>`, and by an ordinal after that only where that's shared too. Code added elsewhere, even
// the same code, leaves it alone; editing the code just before it changes it. A unique hash stays bare, so it still
// tracks moves.
import { isEntry } from "@brianjenkins94/util/env";
import { cstSpans } from "./spans";

interface Span { "type": string | null; "trivia": boolean; "start": number; "end": number; "hash": string | null }

export interface SpanAnchor { "type": string | null; "start": number; "end": number; "id": string }

// The last of `bare`, in close order (where ends never decrease), that ends by `at`.
function lastEndingBy(bare: Span[], at: number): Span | undefined {
	let low = 0;
	let high = bare.length;

	while (low < high) {
		const middle = (low + high) >> 1;

		if (bare[middle].end <= at) {
			low = middle + 1;
		} else {
			high = middle;
		}
	}

	return bare[low - 1];
}

// Every non-trivia span of `src`, in close order. On open, an annotation re-attaches by looking its id up in
// `spanAnchors(current)`. `cst` is `src`'s parse, when the caller has it already: a cache's, say.
export function spanAnchors(src: string, production = "Program", cst: { "spans": unknown[] } = cstSpans(src, production)): SpanAnchor[] {
	const nodes = (cst.spans as Span[]).filter((span) => !span.trivia);
	const total = new Map<string, number>();

	for (const node of nodes) {
		total.set(node.hash, (total.get(node.hash) ?? 0) + 1);
	}

	const bare = nodes.filter((node) => total.get(node.hash) === 1);
	const keys = nodes.map((node) => (total.get(node.hash) === 1
		? node.hash
		: node.hash + "#" + (lastEndingBy(bare, node.start)?.hash ?? "")));
	const shared = new Map<string, number>();

	for (const key of keys) {
		shared.set(key, (shared.get(key) ?? 0) + 1);
	}

	const seen = new Map<string, number>();

	return nodes.map(function(node, index) {
		const key = keys[index];
		const ordinal = seen.get(key) ?? 0;

		seen.set(key, ordinal + 1);

		return {
			"type": node.type,
			"start": node.start,
			"end": node.end,
			"id": shared.get(key) === 1
				? key
				: key + "." + String(ordinal)
		};
	});
}

interface Picks {
	"inside": { "id": string; "bare": boolean; "size": number; "start": number } | undefined;
	"begun": { "id": string; "size": number } | undefined;
	"overlap": { "id": string; "score": number } | undefined;
}

function considerAnchor(picks: Picks, anchor: SpanAnchor, start: number, end: number, score: number): void {
	if (anchor.start >= start && anchor.end <= end) {
		const bare = !anchor.id.includes("#");
		const size = anchor.end - anchor.start;

		// bare beats ordinal'd; then larger beats smaller (the node's own top span).
		if (picks.inside === undefined || (bare && !picks.inside.bare) || (bare === picks.inside.bare && size > picks.inside.size)) {
			picks.inside = {
				"id": anchor.id,
				"bare": bare,
				"size": size,
				"start": anchor.start
			};
		}
	} else if (anchor.start === start && anchor.end > end && (picks.begun === undefined || anchor.end - anchor.start < picks.begun.size)) {
		picks.begun = { "id": anchor.id, "size": anchor.end - anchor.start };
	}

	if (picks.overlap === undefined || score > picks.overlap.score) {
		picks.overlap = { "id": anchor.id, "score": score };
	}
}

// The id that best stands for [start, end) of a node another parser found (TypeScript's, say), whose boundaries needn't
// match BABLR's: the largest bare span inside it, or else the span overlapping it most. But when a span begins where the
// range does and reaches past it, and nothing bare inside begins there too, it's the smallest such span: a line that
// begins a statement running on past it (a `for`'s first line, a `return {`) is that statement, not its loop variable or
// its keyword. Punctuation is never a handle.
export function pickAnchor(anchors: SpanAnchor[], start: number, end: number): string | undefined {
	const picks: Picks = { "inside": undefined, "begun": undefined, "overlap": undefined };

	for (const anchor of anchors) {
		const score = Math.max(0, Math.min(anchor.end, end) - Math.max(anchor.start, start));

		if (anchor.type !== null && score > 0) {
			considerAnchor(picks, anchor, start, end, score);
		}
	}

	const { inside, begun, overlap } = picks;

	return (begun !== undefined && (inside?.start !== start || !inside.bare)
		? begun
		: inside ?? overlap)?.id;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	// (the id of the statement whose text, trimmed, is this)
	const idOf = (source: string, text: string) => spanAnchors(source).find((anchor) => anchor.type === "Statement" && source.slice(anchor.start, anchor.end).trim() === text)?.id;
	const total = idOf("const total = left + right;\n", "const total = left + right");

	// A span keeps its id reformatted, with a comment in it, under other code, or in another file, so what's kept on it
	// stays there. Its own code changed, it gets another.
	assert.notEqual(total, undefined);
	assert.equal(idOf("const   total =\n\tleft + right ;\n", "const   total =\n\tleft + right"), total);
	assert.equal(idOf("// the sum\nconst total = left + /* both */ right;\n", "const total = left + /* both */ right"), total);
	assert.equal(idOf("const left = 1;\nconst right = 2;\nconst total = left + right;\n", "const total = left + right"), total);
	assert.notEqual(idOf("const total = left - right;\n", "const total = left - right"), total);

	// Code that occurs more than once keeps its id as the same code is added elsewhere in the file.
	const second = "function first(a) {\n\tif (a) {\n\t\treturn;\n\t}\n}\n\nfunction second(b) {\n\tif (b) {\n\t\treturn;\n\t}\n}\n";
	// (the id of the first `return;` after `after`)
	const returnAfter = (source: string, after: string) => spanAnchors(source).find((anchor) => anchor.type === "Statement" && source.slice(anchor.start, anchor.end) === "return" && anchor.start > source.indexOf(after))?.id;

	assert.notEqual(returnAfter(second, "function second"), undefined);
	assert.equal(returnAfter("function zero(z) {\n\tif (z) {\n\t\treturn;\n\t}\n}\n\n" + second, "function second"), returnAfter(second, "function second"));

	// A line that begins a statement stands for the statement, not its first token.
	const returning = "function make(a) {\n\treturn {\n\t\t\"a\": a\n\t};\n}\n\nfunction other() {\n\treturn {};\n}\n";
	const line = returning.indexOf("return {\n");
	const anchors = spanAnchors(returning);
	const picked = anchors.find((anchor) => anchor.id === pickAnchor(anchors, line, line + "return {".length));

	assert.equal(returning.slice(picked?.start, picked?.end), "return {\n\t\t\"a\": a\n\t}");

	// What follows a comparison's `<` is tried as a type argument first, and read as the code it is when it isn't one.
	assert.notEqual(idOf(`wait(left < 10, \`took \${right - left} ms\`);\n`, `wait(left < 10, \`took \${right - left} ms\`)`), undefined);
	assert.notEqual(idOf("left < (right < total ? 1 : 2);\n", "left < (right < total ? 1 : 2)"), undefined);
}
