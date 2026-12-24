import { isEntry } from "@brianjenkins94/util/env";

const MOST_CHARACTERS = 30_000;
const MOST_FILES = 50;

// Text an agent is answered with, its middle left out once it's longer than an agent can use: how it began, and more of
// how it ended, where a run says what went wrong. `instead` says how to read the rest.
export function cut(text: string, instead: string): string {
	if (text.length <= MOST_CHARACTERS) {
		return text;
	}

	const start = text.slice(0, MOST_CHARACTERS / 3).replace(/[^\n]*$/u, "") || text.slice(0, MOST_CHARACTERS / 3);
	const end = text.slice(-MOST_CHARACTERS * 2 / 3).replace(/^[^\n]*\n/u, "");

	return `${start}\n… ${(text.length - start.length - end.length).toLocaleString("en-US")} characters left out here: ${instead} …\n\n${end}`;
}

// The first of a list of files, and how many there are when that isn't all of them.
export function cutFiles<T extends { "files"?: string[] }>(answer: T): T & { "changed"?: number } {
	return answer.files === undefined || answer.files.length <= MOST_FILES
		? answer
		: {
				...answer,
				"files": answer.files.slice(0, MOST_FILES),
				"changed": answer.files.length
			};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const long = Array.from({ "length": 60_000 }, (_, index) => `line ${String(index)}`).join("\n");
	const short = cut(long, "read it in parts");

	assert.equal(cut("one\ntwo", "read it in parts"), "one\ntwo");
	assert.ok(short.length < 31_000);
	assert.match(short, /^line 0\nline 1\n/u);
	assert.match(short, /\n… [\d,]+ characters left out here: read it in parts …\n/u);
	assert.match(short, /\nline 59998\nline 59999$/u);
	// (a line with no break in it is cut too)
	assert.ok(cut("x".repeat(587_000), "read it in parts").length < 31_000);
	assert.deepEqual(cutFiles({
		"files": Array.from({ "length": 60 }, String)
	}).changed, 60);
}
