import type { Span } from "@brianjenkins94/editor-api/annotations";
import { isEntry } from "@brianjenkins94/util/env";

// A step of a program, by its offsets: what it's called, and the comment above it.
export interface Step { "start": number; "end": number; "label": string; "comment"?: string }

const OWN = new Set(["ClassDeclaration", "FunctionDeclaration"]);

// A statement at the top level, by its offsets: whether it's a function or class, and its first name (none for an import).
export interface Statement { "start": number; "end": number; "own": boolean; "name"?: string }

// The statements of `source`, by its spans.
export function statementsIn(source: string, spans: readonly Span[]): Statement[] {
	const statements: { "start": number; "end": number; "spans": Span[] }[] = [];

	for (const span of spans.filter(({ type }) => type !== "Program" && type !== "EmptyStatement").toSorted((one, other) => one.start - other.start || other.end - one.end)) {
		const last = statements.at(-1);

		if (last !== undefined && span.start < last.end) {
			last.spans.push(span);
		} else {
			statements.push({
				"start": span.start,
				"end": span.end,
				"spans": [span]
			});
		}
	}

	return statements.map(({ start, end, spans: [first, ...inside] }) => {
		const named = [first, ...inside].find(({ type }) => type === "Identifier");

		return {
			"start": start,
			"end": end,
			// (`export function add() {}` ends where its function does)
			"own": [first, ...inside].some((span) => OWN.has(span.type) && span.end === end),
			...first.type === "ImportDeclaration" || named === undefined
				? {}
				: { "name": source.slice(named.start, named.end) }
		};
	});
}

// The comment right above a statement, `gap` being what's between it and the one before, whose own line a comment can
// trail.
function above(gap: string, first: boolean): string {
	const lines = gap.split("\n").slice(first
		? 0
		: 1, -1);

	return lines.slice(lines.findLastIndex((line) => line.trim() === "") + 1).join("\n");
}

function textOf(comment: string): string {
	return comment.split("\n").map((line) => line.trim().replace(/^(?:\/\/|\/\*+|\*(?!\/))|\*\/$/gu, "").trim()).filter((line) => line !== "").join(" ");
}

// The steps of `source`, by its statements, or as far as they've been read: those with no blank line between them are one, a comment above a statement
// starts one, and a function or class is its own.
export function stepsIn(source: string, statements: readonly Statement[]): Step[] {
	const steps: (Omit<Step, "label"> & { "own": boolean; "names": string[] })[] = [];
	let until = 0;

	for (const { start, end, own, name } of statements) {
		const gap = source.slice(until, start);
		const comment = above(gap, steps.length === 0);
		const names = name === undefined
			? []
			: [name];
		const step = steps.at(-1);

		if (step === undefined || step.own || own || comment !== "" || /\n\s*\n/u.test(gap)) {
			steps.push({
				"start": comment === ""
					? start
					: until + gap.lastIndexOf(comment),
				"end": end,
				...comment === ""
					? {}
					: { "comment": textOf(comment) },
				"own": own,
				"names": names
			});
		} else {
			step.end = end;
			step.names.push(...names);
		}

		until = end;
	}

	return steps.map(({ own, names, ...step }) => ({
		...step,
		"label": step.comment ?? (names.length > 1
			? `${names[0]} … ${names.at(-1)}`
			: names[0] ?? "imports")
	}));
}

// Where a step is after `length` characters at `offset` became `text`: it moves with its code until the file's read again.
export function moved(step: Step, { offset, length, text }: { "offset": number; "length": number; "text": string }): Step {
	const by = text.length - length;

	if (offset >= step.end) {
		return step;
	}

	return offset + length <= step.start
		? { ...step, "start": step.start + by, "end": step.end + by }
		: { ...step, "start": Math.min(step.start, offset), "end": Math.max(step.end, offset + length) + by };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { cstSpansAsync, spanAnchors } = await import("@brianjenkins94/bablr-language-ts");

	const source = [
		"import { readFileSync } from \"node:fs\";",
		"import * as path from \"node:path\"; // (one that trails)",
		"",
		"// What it costs,",
		"// each day.",
		"const rate = 2;",
		"const days = 7;",
		"export async function priced(count) {",
		"\treturn count * rate;",
		"}",
		"",
		"/** A box. */",
		"export default class Box {}",
		"",
		"let total = 0;",
		"for (const day of [1, 2]) {",
		"",
		"\ttotal += priced(day);",
		"}",
		"console.log(total);",
		"// The end.",
		""
	].join("\n");
	const statements = statementsIn(source, spanAnchors(source, "Program", await cstSpansAsync(source, "Program", {})).filter(({ type }) => type !== null));
	const steps = stepsIn(source, statements);
	const lines = ({ start, end }: Step) => [start, end].map((at) => source.slice(0, at).split("\n").length);

	assert.deepEqual(steps.map((step) => [step.label, ...lines(step)]), [
		["imports", 1, 2],
		["What it costs, each day.", 4, 7],
		["priced", 8, 10],
		["A box.", 12, 13],
		["total … console", 15, 20]
	]);

	// Read as far as the function, its steps so far are the ones it ends with.
	assert.deepEqual(stepsIn(source, statements.slice(0, 5)), steps.slice(0, 3));

	// A step's box stays on its code as the file's typed in.
	const [, costs] = steps;
	const at = source.indexOf("7;");
	const text = source.slice(costs.start, costs.end);

	assert.equal(("new\n" + source).slice(moved(costs, { "offset": 0, "length": 0, "text": "new\n" }).start).startsWith(text), true);
	assert.deepEqual(moved(costs, { "offset": at, "length": 1, "text": "365" }), { ...costs, "end": costs.end + 2 });
	assert.deepEqual(moved(costs, { "offset": source.indexOf("let total"), "length": 3, "text": "const" }), costs);
}
