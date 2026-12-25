import type { CstSpan as Spanned } from "@brianjenkins94/bablr-language-ts";
import type { SpanShape } from "@brianjenkins94/editor-api/spans";
import { joinSpans, piecesOf, spanAnchors } from "@brianjenkins94/bablr-language-ts";
import { isEntry } from "@brianjenkins94/util/env";
import { blobOid } from "../shared/blob-oid";

export interface ParsedNode { "type": string | null; "start": number; "end": number; "id": string; "text": string | null }

export type Parse = ({ "nodes": ParsedNode[]; "comments": number[] } | { "why": string }) & { "blob": string };

export interface CstSpan { "type": string | null; "start": number; "end": number; "token": boolean; "trivia": boolean; "text"?: string | null }

export interface Kept {
	"get": (key: string) => Promise<ArrayBuffer | undefined>;
	"put": (key: string, bytes: ArrayBuffer) => Promise<void>;
}

export interface Spans { "span": <T>(name: string, attrs: Record<string, number | string | boolean>, run: (span: { "end": (attrs?: Record<string, number | string | boolean>) => void }) => T) => T }

const HELD = 64;

export function parseOf(anchors: readonly { "type": string | null; "start": number; "end": number; "id": string }[], spans: readonly CstSpan[]): { "nodes": ParsedNode[]; "comments": number[] } {
	const code = spans.filter((span) => !span.trivia);

	return {
		"nodes": anchors.map(({ type, start, end, id }, index) => ({
			"type": type,
			"start": start,
			"end": end,
			"id": id,
			"text": code[index]?.text ?? null
		})),
		"comments": spans.filter((span) => span.type === "Comment").flatMap((span) => [span.start, span.end])
	};
}

export function spansOf({ nodes }: { "nodes": readonly ParsedNode[] }): { "spans": CstSpan[] } {
	return {
		"spans": nodes.map((node) => ({
			...node,
			"token": node.text !== null,
			"trivia": false
		}))
	};
}

export function shapesOf({ nodes }: { "nodes": readonly ParsedNode[] }): SpanShape[] {
	const tokens = nodes.filter((node) => node.text !== null).toSorted((left, right) => left.start - right.start);
	const firstAt = (offset: number): number => {
		let low = 0;
		let high = tokens.length;

		while (low < high) {
			const middle = (low + high) >> 1;

			if (tokens[middle].start < offset) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}

		return low;
	};

	return nodes.filter((node): node is ParsedNode & { "type": string } => node.type !== null).map((node) => {
		const atoms: string[] = [];

		for (let at = firstAt(node.start); at < tokens.length && tokens[at].end <= node.end; at += 1) {
			atoms.push(tokens[at].text ?? "");
		}

		return {
			"id": node.id,
			"type": node.type,
			"start": node.start,
			"end": node.end,
			"atoms": atoms
		};
	});
}

async function pack(value: unknown): Promise<ArrayBuffer> {
	return new Response(new Blob([
		JSON.stringify(value)
	]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
}

async function unpack<T>(bytes: ArrayBuffer): Promise<T> {
	return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()) as T;
}

// What's kept of a piece of a source: its code's spans and its comments.
type Piece = Pick<Spanned, "type" | "start" | "end" | "token" | "trivia" | "hash" | "text" | "children">;

// Each text is parsed a piece at a time, and each piece kept, so a text that's an edit of another costs what was
// edited, and one left partway is taken up where it was left.
export function parser({ version, kept, parse, log }: {
	"version": string;
	"kept": Kept;
	"parse": (source: string, signal: AbortSignal) => Promise<readonly Spanned[]>;
	"log": Spans;
}): (source: string, signal: AbortSignal) => Promise<Parse> {
	const held = new Map<string, Parse>();
	const keptAs = async <T>(key: string): Promise<T | undefined> => {
		const bytes = await kept.get(key).catch(() => undefined);

		return bytes === undefined
			? undefined
			: unpack<T>(bytes).catch(() => undefined);
	};
	const spansIn = async (text: string, signal: AbortSignal): Promise<Piece[]> => (await parse(text, signal)).filter((span) => !span.trivia || span.type === "Comment").map(({ type, start, end, token, trivia, hash, text, children }) => ({
		"type": type,
		"start": start,
		"end": end,
		"token": token,
		"trivia": trivia,
		"hash": hash,
		"text": text,
		...children === undefined
			? {}
			: { "children": children }
	}));
	const fromPieces = async (source: string, signal: AbortSignal): Promise<{ "spans": Piece[]; "pieces": number; "parsed": number }> => {
		const texts = piecesOf(source);
		const keys = await Promise.all(texts.map(async (text) => `${version}/piece/${await blobOid(text)}`));
		const found = await Promise.all(keys.map(keptAs<Piece[]>));
		const pieces: { "spans": Piece[]; "length": number }[] = [];

		for (const [index, text] of texts.entries()) {
			const spans = found[index] ?? await spansIn(text, signal);

			if (found[index] === undefined) {
				await kept.put(keys[index], await pack(spans)).catch(() => undefined);
			}

			pieces.push({ "spans": spans, "length": text.length });
		}

		return {
			"spans": joinSpans(pieces),
			"pieces": texts.length,
			"parsed": found.filter((each) => each === undefined).length
		};
	};
	const hold = (key: string, parsed: Parse): Parse => {
		held.delete(key);
		held.set(key, parsed);

		for (const oldest of [
			...held.keys()
		].slice(0, Math.max(0, held.size - HELD))) {
			held.delete(oldest);
		}

		return parsed;
	};

	return async (source, signal) => {
		const blob = await blobOid(source);
		const key = version + "/" + blob;
		const known = held.get(key);

		if (known !== undefined) {
			return hold(key, known);
		}

		return log.span("editor.bablr.parses.parse", { "bytes": source.length }, async (span) => {
			// (only a text parsed whole, or that can't be, is kept as one)
			const whole = await keptAs<Parse>(key);

			if (whole !== undefined) {
				span.end({ "cached": true });

				return hold(key, whole);
			}

			const parsedOf = (spans: readonly Piece[]): Parse => ({
				...parseOf(spanAnchors(source, "Program", { "spans": spans as Piece[] }), spans),
				"blob": blob
			});

			try {
				const { spans, pieces, parsed } = await fromPieces(source, signal);

				span.end({ "cached": parsed === 0, "pieces": pieces, "parsed": parsed });

				return hold(key, parsedOf(spans));
			} catch (error) {
				if (signal.aborted) {
					throw error;
				}
			}

			// (a piece that doesn't parse was cut in the middle of something, or its text doesn't parse either)
			const parsed = await spansIn(source, signal).then(parsedOf, (error: unknown): Parse => {
				if (signal.aborted) {
					throw error;
				}

				return {
					"why": error instanceof Error
						? error.message
						: String(error),
					"blob": blob
				};
			});

			await kept.put(key, await pack(parsed)).catch(() => undefined);
			span.end({ "cached": false });

			return hold(key, parsed);
		});
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { cstSpansAsync } = await import("@brianjenkins94/bablr-language-ts");
	const store = new Map<string, ArrayBuffer>();
	const asked: string[] = [];
	// (as one just opened, with what others kept)
	const opened = () => parser({
		"version": "1",
		"kept": {
			"get": (key) => Promise.resolve(store.get(key)),
			"put": (key, bytes) => {
				store.set(key, bytes);

				return Promise.resolve();
			}
		},
		"parse": async (source, signal) => {
			asked.push(source);

			return (await cstSpansAsync(source, "Program", { "signal": signal })).spans;
		},
		"log": { "span": (_name, _attrs, run) => run({ "end": () => undefined }) }
	});
	const { signal } = new AbortController();
	const source = "// (one)\nconst one = 1;\n\nfunction two() {\n\treturn one;\n}\n\nfunction three() {\n\treturn two();\n}\n";
	const first = await opened()(source, signal);

	assert.ok("nodes" in first);

	const whole = await cstSpansAsync(source, "Program", {});

	assert.deepEqual(first, { ...parseOf(spanAnchors(source, "Program", whole), whole.spans), "blob": await blobOid(source) });

	// A text parsed once isn't parsed again, and an edit of it costs only what was edited.
	asked.length = 0;
	assert.deepEqual(await opened()(source, signal), first);
	assert.deepEqual(asked, []);
	await opened()(source.replace("return one", "return one + 1"), signal);
	assert.deepEqual(asked, ["\nfunction two() {\n\treturn one + 1;\n}\n"]);

	// Code in a template isn't taken for a statement, and a text that can't be parsed says why, asked once.
	const template = "const text = `\nconst a = 1;\n`;\n";

	assert.ok("nodes" in await opened()(template, signal));
	assert.ok("why" in await opened()("const = ;\n", signal));
	asked.length = 0;
	assert.ok("why" in await opened()("const = ;\n", signal));
	assert.deepEqual(asked, []);
}
