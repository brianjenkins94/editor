import { isEntry } from "@brianjenkins94/util/env";

const WIDTH = 100;

// JSON on one line, with room to wrap after a comma. (A line break in a text is escaped, so those here are JSON's own.)
const compactly = (value: unknown) => (JSON.stringify(value, null, 1) ?? "").replaceAll(/,\n\s*/gu, ", ").replaceAll(/\n\s*/gu, "");

const indented = (text: string) => text.split("\n").map((line) => "  " + line).join("\n");

// A value as a person reads it: a line for each of an object's keys, and text as it is, its line breaks its own, where
// JSON would have a file's contents on one line.
export function said(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}

	const compact = compactly(value);

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return compact.length > WIDTH
			? JSON.stringify(value, null, 2)
			: compact;
	}

	return Object.entries(value).map(function([key, each]) {
		const text = said(each);
		// (an object's or a text's lines go under its key; a list's start beside it)
		const under = text.includes("\n") && !Array.isArray(each);

		return under || (typeof each === "object" && each !== null && !Array.isArray(each) && text !== "")
			? `${key}:\n${indented(text)}`
			: `${key}: ${text}`;
	}).join("\n");
}

// What a tool answered: its JSON as `said` says it, and anything else, an error or plain text, as it came.
export function saidOf(answer: string): string {
	try {
		return said(JSON.parse(answer));
	} catch {
		return answer;
	}
}

const onOneLine = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

function entry(key: string, value: unknown) {
	return `${key}: ${onOneLine(typeof value === "string"
		? value
		: compactly(value))}`;
}

// A question on one line: a lone text is itself, as a path or a pattern reads without its name.
export function askedGist(args: Record<string, unknown>): string {
	const entries = Object.entries(args);

	return entries.length === 1 && typeof entries[0][1] === "string"
		? onOneLine(entries[0][1])
		: entries.map(([key, value]) => entry(key, value)).join(", ");
}

// An answer on one line: how long its text is, or its list, else what it says that wasn't in the question.
export function gotGist(answer: string, args: Record<string, unknown> = {}): string {
	let value: unknown;

	try {
		value = JSON.parse(answer);
	} catch {
		return answer.trim().split("\n")[0];
	}

	if (Array.isArray(value)) {
		return `${String(value.length)} in a list`;
	}

	if (typeof value !== "object" || value === null) {
		return onOneLine(String(value));
	}

	const entries = Object.entries(value).filter(([key, each]) => JSON.stringify(each) !== JSON.stringify(args[key]));
	const text = entries.map(([, each]) => (typeof each === "string"
		? each.trimEnd().split("\n").length
		: 0)).find((lines) => lines > 1);

	if (text !== undefined) {
		return `${String(text)} lines`;
	}

	const list = entries.find(([, each]) => Array.isArray(each) && each.length !== 1);

	return list === undefined
		? entries.map(([key, each]) => entry(key, each)).join(", ")
		: `${String((list[1] as unknown[]).length)} ${list[0]}`;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	assert.equal(said({
		"prices": [10, 5],
		"tab": undefined
	}), "prices: [10, 5]\ntab: ");
	assert.equal(saidOf(JSON.stringify({
		"path": "a.txt",
		"content": "one\ntwo",
		"at": { "line": 2 }
	}, null, 2)), "path: a.txt\ncontent:\n  one\n  two\nat:\n  line: 2");
	assert.equal(saidOf("The person denied files_read."), "The person denied files_read.");

	assert.equal(askedGist({ "path": "tools/shop/tools.ts" }), "tools/shop/tools.ts");
	assert.equal(askedGist({
		"prices": [10, 5],
		"note": "one\ntwo"
	}), "prices: [10, 5], note: one two");
	assert.equal(gotGist(JSON.stringify({ "path": "a.ts", "lines": 3, "content": "1\n2\n3\n" }), { "path": "a.ts" }), "3 lines");
	assert.equal(gotGist(JSON.stringify({
		"files": ["a", "b"],
		"truncated": false
	})), "2 files");
	assert.equal(gotGist(JSON.stringify({ "files": [], "truncated": false })), "0 files");
	assert.equal(gotGist(JSON.stringify({ "total": 18 }), {
		"prices": [10, 5]
	}), "total: 18");
	assert.equal(gotGist("a.ts doesn't exist\n  at read"), "a.ts doesn't exist");
}
