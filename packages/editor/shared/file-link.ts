import { isEntry } from "@brianjenkins94/util/env";

export interface Place { "line": number; "column"?: number }

export interface FileLink { "path": string; "start"?: Place; "end"?: Place }

// The page a person is at, as the shell answers the workbench: `link.page`.
export interface LinkPage { "address": string; "hash": string; "repo"?: { "owner": string; "repo": string } }

const LINK = /^#\/(?<path>[^:]+)(?::(?<start>[1-9]\d*(?::[1-9]\d*)?)(?:-(?<end>[1-9]\d*(?::[1-9]\d*)?))?)?$/u;

function placeOf(text: string): Place {
	const [line, column] = text.split(":").map(Number);

	return column === undefined
		? { "line": line }
		: { "line": line, "column": column };
}

export function parseFileLink(hash: string): FileLink | undefined {
	const { path, start, end } = LINK.exec(hash)?.groups ?? {};

	if (path === undefined) {
		return undefined;
	}

	try {
		return {
			"path": decodeURIComponent(path),
			...start !== undefined && { "start": placeOf(start) },
			...end !== undefined && { "end": placeOf(end) }
		};
	} catch {
		// (a % that encodes nothing: not a link of ours)
		return undefined;
	}
}

const said = ({ line, column }: Place): string => (column === undefined
	? String(line)
	: `${String(line)}:${String(column)}`);

export function fileLinkHash({ path, start, end }: FileLink): string {
	return `#/${path.split("/").map(encodeURIComponent).join("/")}${start === undefined
		? ""
		: `:${said(start)}`}${end === undefined
		? ""
		: `-${said(end)}`}`;
}

// A selection as short as says it, counted from 0 as VS Code counts: a caret is its line, and whole lines are lines.
export function linkOfSelection(path: string, { start, end }: Record<"end" | "start", { "line": number; "character": number }>, lengthOf: (line: number) => number): FileLink {
	const beforeNext = end.character === 0 && end.line > start.line;
	const last = beforeNext
		? end.line - 1
		: end.line;
	const caret = start.line === end.line && start.character === end.character;

	if (caret || (start.character === 0 && (beforeNext || end.character === lengthOf(end.line)))) {
		return {
			"path": path,
			"start": { "line": start.line + 1 },
			...last > start.line && { "end": { "line": last + 1 } }
		};
	}

	return {
		"path": path,
		"start": { "line": start.line + 1, "column": start.character + 1 },
		"end": { "line": end.line + 1, "column": end.character + 1 }
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const lines = ["export const one = 1;", "export const two = 2;", ""];
	const copied = (path: string, from: [number, number], to: [number, number]): string => fileLinkHash(linkOfSelection(path, {
		"start": { "line": from[0], "character": from[1] },
		"end": { "line": to[0], "character": to[1] }
	}, (line) => lines[line].length));

	// what's selected is said as short as says it
	assert.equal(copied("src/page.ts", [1, 4], [1, 4]), "#/src/page.ts:2");
	assert.equal(copied("src/page.ts", [0, 0], [1, 21]), "#/src/page.ts:1-2");
	assert.equal(copied("src/page.ts", [0, 0], [1, 0]), "#/src/page.ts:1");
	assert.equal(copied("src/page.ts", [0, 13], [1, 6]), "#/src/page.ts:1:14-2:7");

	// and reads back as what it was, whatever the file's called
	for (const link of [
		{ "path": "src/page.ts" },
		{ "path": "notes/50% off: a list.md", "start": { "line": 3 } },
		{ "path": "a.ts", "start": { "line": 1, "column": 14 }, "end": { "line": 2, "column": 7 } }
	]) {
		assert.deepEqual(parseFileLink(fileLinkHash(link)), link);
	}

	// another hash is none: the page's own, or a TypeScript Playground's
	assert.deepEqual(["", "#top", "#code/abc", "#/a.ts:x"].map(parseFileLink), [undefined, undefined, undefined, undefined]);
}
