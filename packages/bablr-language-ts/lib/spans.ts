// Every CST node's source span [start, end) and content hash, read off the tree BABLR parses. The tree carries neither,
// and this shape can be cached where a tree can't (the bablr worker's IndexedDB). The CST is lossless, so the offsets
// are exact, and the walk checks that they add up to the source's length.
//
// A field a shift built (a member, a call, a binary, an assignment) holds one property per step, each the whole
// expression so far: the last is the field's node. Trivia is what sits under an unnamed `#` reference, and never enters
// a parent's hash, so a reindent or a comment edit leaves every hash alone. A cover node (`_`) shares its span with the
// node it wraps.
import { freezeRecord } from "@bablr/agast-helpers/object";
import { LiteralTag, NullNode, Property, TreeNode } from "@bablr/agast-helpers/symbols";
import * as Tags from "@bablr/agast-helpers/tags";
import { getOpenTag, parseTag, parseTagType } from "@bablr/agast-helpers/tree";
import { m } from "@bablr/helpers/grammar";
import { isEntry } from "@brianjenkins94/util/env";
import { streamParse, treeParse } from "bablr";
import TypeScript from "./grammar";

const COVER = Symbol.for("_");

// `src` with every UTF-16 surrogate as U+FFFD and every NUL as U+0001, at the same length. BABLR's runtime miscounts
// astral characters and can't advance over a NUL, so either one failed the whole file. Each stand-in is legal wherever
// what it replaces is, and the tree is indexed against the original source, so text and hashes are the source's own.
function parseable(src) {
	return src.replace(/[\u{10000}-\u{10FFFF}]/gu, "��").replace(/[\uD800-\uDFFF]/gu, "�").replaceAll("\0", "\u0001");
}

// BABLR can't parse "": its root cover has no production name, so `emptyables` never applies to it.
function emptyIndex() {
	const hash = nodeHash("Program", []);

	return {
		"spans": [
			{
				"type": "Program",
				"field": null,
				"start": 0,
				"end": 0,
				"token": false,
				"cover": false,
				"trivia": false,
				"hash": hash,
				"text": null
			}
		],
		"length": 0,
		"hash": nodeHash(null, [hash])
	};
}

function matcherFor(production) {
	if (production === "Expression") {
		return m`<Expression />`;
	}

	if (production === "Statement") {
		return m`<Statement />`;
	}

	return m`<Program />`;
}

export interface CstSpan {
	// null for an anonymous token
	"type": string | null;
	// the reference the node was emitted under (`callee`, `openArgumentsToken`, …)
	"field": string | null;
	"start": number;
	"end": number;
	"token": boolean;
	"cover": boolean;
	"trivia": boolean;
	// null for trivia
	"hash": string | null;
	// a code token's text; null for any other node and for trivia
	"text": string | null;
	// the Program's only: the hashes its own is made of, one a statement
	"children"?: string[];
}

// A content address for nodes, not a cryptographic one.
function hash64(text) {
	let h1 = 0xDEADBEEF;
	let h2 = 0x41C6CE57;

	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index);

		h1 = Math.imul(h1 ^ code, 2654435761);
		h2 = Math.imul(h2 ^ code, 1597334677);
	}

	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

	return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

// Literal text comes JSON-quoted, so it can't collide with a child's hash.
function nodeHash(type, parts) {
	return hash64((type ?? "") + "\0" + parts.join("\0"));
}

// Trivia is what the trivia hook emits under an unnamed `#` reference. A named one, such as `#separatorTokens`, is a
// code token the grammar keeps unbound.
function isTriviaReference(reference) {
	return reference?.type === "#" && (reference.name === null || reference.name === undefined);
}

// A shifted field's last step only, then the node's own literals.
function partsOfNode(node) {
	const parts = [];

	for (const tag of Tags.traverse(node.value.tags)) {
		if (tag.type === Property) {
			const { reference, "node": child, shift } = tag.value;

			// a shift's step replaces the field's step before it: the expression so far, its left operand inside it
			if (shift !== undefined && shift !== null) {
				const at = parts.findLastIndex((part) => part.node !== undefined && !isTriviaReference(part.reference));

				parts[at] = { "reference": parts[at].reference, "node": child };
			} else {
				parts.push({ "reference": reference, "node": child });
			}
		} else if (parseTagType(tag) === LiteralTag) {
			parts.push({ "literal": parseTag(tag).value });
		}
	}

	return parts;
}

function closeSpan(spans, entry, end, text, hashed) {
	const hash = entry.trivia
		? null
		: nodeHash(entry.type, hashed);

	spans.push({
		...entry,
		"text": entry.trivia || !entry.token
			? null
			: text,
		"end": end,
		"hash": hash,
		...entry.type === "Program"
			? { "children": hashed }
			: {}
	});

	return { "hash": hash, "end": end, "text": text };
}

function indexParts(node, offset, trivia, spans, src) {
	const hashed = [];
	let text = "";
	let at = offset;

	for (const part of partsOfNode(node)) {
		if (part.literal !== undefined) {
			const literal = src.slice(at, at + part.literal.length);

			at += literal.length;
			text += literal;

			if (!trivia) {
				hashed.push(JSON.stringify(literal));
			}
		} else if (part.node?.type === TreeNode) {
			const child = indexNode(part.node, part.reference, at, trivia, spans, src);

			at = child.end;
			text += child.text;

			if (!trivia && !isTriviaReference(part.reference)) {
				hashed.push(child.hash);
			}
		} else if (part.node !== undefined && part.node.type !== NullNode) {
			throw new Error(`cstSpans: a ${String(part.node.type?.description ?? part.node.type)} where a node was expected`);
		}
	}

	return { "hashed": hashed, "text": text, "end": at };
}

// Spans are pushed children before parents.
function indexNode(node, reference, offset, inTrivia, spans, src) {
	const trivia = inTrivia || isTriviaReference(reference);
	const { value } = node;
	const entry = {
		"type": value.name?.description ?? null,
		"field": reference?.name ?? null,
		"start": offset,
		"token": Boolean(value.flags?.token),
		"cover": value.type === COVER,
		"trivia": trivia
	};
	const open = getOpenTag(node);
	const literalValue = open === null || open === undefined
		? undefined
		: parseTag(open).value.literalValue;

	// a self-closing token: its text is inline
	if (literalValue !== null && literalValue !== undefined) {
		const end = offset + literalValue.length;
		const literal = src.slice(offset, end);

		return closeSpan(spans, entry, end, literal, [
			JSON.stringify(literal)
		]);
	}

	const { hashed, text, end } = indexParts(node, offset, trivia, spans, src);

	return closeSpan(spans, entry, end, text, hashed);
}

function indexTree(tree, src) {
	const spans = [];
	const root = indexNode(tree, null, 0, false, spans, src);

	if (root.end !== src.length) {
		throw new Error(`cstSpans: walked ${root.end} characters of a ${src.length}-character source`);
	}

	return {
		"spans": spans,
		"length": root.end,
		"hash": nodeHash(null, root.hash === null
			? []
			: [root.hash])
	};
}

// Spans are in close order, children before parents.
export function cstSpans(src, production = "Program"): { "spans": CstSpan[]; "length": number; "hash": string } {
	if (src === "") {
		return emptyIndex();
	}

	return indexTree(treeParse(TypeScript, matcherFor(production), parseable(src)), src);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted === true) {
		throw new DOMException("cstSpans aborted", "AbortError");
	}
}

// cstSpans, paced: `streamParse` is a lazy tag generator, so the VM advances only as tags are pulled. Awaiting a
// macrotask every `budget` tags lets the host handle messages between chunks, and `signal`, checked at each, cancels
// the parse with an AbortError without killing the worker.
export async function cstSpansAsync(src, production = "Program", options: { "signal"?: AbortSignal; "budget"?: number } = {}): Promise<{ "spans": CstSpan[]; "length": number; "hash": string }> {
	const { signal, budget = 1500 } = options;

	throwIfAborted(signal);

	if (src === "") {
		return emptyIndex();
	}

	const parse = streamParse(TypeScript, matcherFor(production), parseable(src), undefined, freezeRecord({
		"tree": true,
		"emitEffects": false,
		"spans": null,
		"holdShiftedNodes": false,
		"holdUndefinedAttributes": false
	}))[Symbol.iterator]();
	let step = parse.next();

	for (let seen = 1; step.done !== true; seen += 1) {
		if (seen % budget === 0) {
			throwIfAborted(signal);

			await new Promise(function(resolve) {
				setTimeout(resolve, 0);
			});
		}

		step = parse.next();
	}

	return indexTree(step.value, src);
}

// A line that begins with one of these begins a statement, whatever comes before it.
const BEGINS = /^(?:import|export|const|let|var|function|async function|class|abstract class|interface|type|enum|declare|namespace|if|for|switch|try)\b/u;

// `src` in pieces that parse on their own, each a statement or a few, with what's before it: an edit to one leaves the
// others' text, and so their parse, as it was. One cut where no statement ends (in a template, say) doesn't parse.
export function piecesOf(src: string): string[] {
	const pieces: string[] = [];
	let from = 0;
	let begun = "";
	// (where the comments before a statement begin)
	let leading = 0;

	for (let at = 0; at < src.length;) {
		const next = src.indexOf("\n", at) + 1 || src.length;
		const line = src.slice(at, next);
		const word = BEGINS.exec(line)?.[0];

		if (word !== undefined) {
			if (begun !== "" && !(word === "import" && begun === "import")) {
				pieces.push(src.slice(from, leading));
				from = leading;
			}

			begun = word;
		}

		if (!/^(?:\/\/.*)?\s*$/u.test(line)) {
			leading = next;
		}

		at = next;
	}

	return [
		...pieces,
		src.slice(from)
	];
}

// The spans of a source from its pieces' (piecesOf's), as cstSpans gives them for the whole. Trivia can be left out.
export function joinSpans<T extends Pick<CstSpan, "type" | "start" | "end" | "trivia" | "hash" | "children">>(pieces: readonly { "spans": readonly T[]; "length": number }[]): T[] {
	const spans: T[] = [];
	const programs: T[] = [];
	let root: T | undefined;
	let offset = 0;

	for (const piece of pieces) {
		for (const span of piece.spans) {
			const placed = { ...span, "start": span.start + offset, "end": span.end + offset };

			if (span.type === "Program") {
				programs.push(placed);
			} else if (span === piece.spans.at(-1)) {
				root ??= placed;
			} else {
				spans.push(placed);
			}
		}

		offset += piece.length;
	}

	const children = programs.flatMap((program) => program.children);
	const program = {
		...programs[0],
		"end": programs.at(-1).end,
		"hash": nodeHash("Program", children),
		"children": children
	};

	return [
		...spans,
		program,
		{
			...root,
			"end": offset,
			"hash": nodeHash(null, [program.hash])
		}
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const joined = (source: string) => joinSpans(piecesOf(source).map((piece) => cstSpans(piece)));
	// (trivia's order is nobody's to read, only where the comments are)
	const code = (spans: readonly CstSpan[]) => spans.filter((span) => !span.trivia);
	const comments = (spans: readonly CstSpan[]) => spans.filter((span) => span.type === "Comment").map(({ start, end }) => [start, end]);
	const source = "// what it's for\nimport { a } from \"a\";\nimport { b } from \"b\";\n\n// (one)\nconst one = a(1);\n\none.go();\n\n/* both\n * lines */\nexport function two(x: number) {\n\t// inside\n\treturn x + one;\n}\n\nif (two(1)) {\n\tb();\n} else {\n\ta();\n}\n\nfor (const each of [1]) {\n\tb(each);\n}\n// the end\n";

	// A source's spans are the same from its pieces as from the whole.
	assert.equal(piecesOf(source).length, 5);
	assert.equal(piecesOf(source).join(""), source);
	assert.deepEqual(code(joined(source)), code(cstSpans(source).spans));
	assert.deepEqual(comments(joined(source)), comments(cstSpans(source).spans));

	// An edit to one statement leaves every other piece as it was.
	assert.equal(piecesOf(source.replace("a(1)", "a(1, 2)")).filter((piece) => !piecesOf(source).includes(piece)).length, 1);

	// A piece cut inside a template doesn't parse, so it's never taken for a statement.
	assert.throws(() => joined("const text = `\nconst a = 1;\n`;\n"));
}
