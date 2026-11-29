// Links to a file, a line or a range, in the address's hash (shared/file-link.ts): #/src/page.ts:12-20.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { fileLinkHash, linkOfSelection, parseFileLink } from "../shared/file-link.ts";

test("a hash names a file, a line, lines, or characters", () => {
	assert.deepEqual(parseFileLink("#/src/page.ts"), { "path": "src/page.ts" });
	assert.deepEqual(parseFileLink("#/src/page.ts:12"), { "path": "src/page.ts", "start": { "line": 12 } });
	assert.deepEqual(parseFileLink("#/src/page.ts:12-20"), { "path": "src/page.ts", "start": { "line": 12 }, "end": { "line": 20 } });
	assert.deepEqual(parseFileLink("#/src/page.ts:12:5-14:2"), { "path": "src/page.ts", "start": { "line": 12, "column": 5 }, "end": { "line": 14, "column": 2 } });
	assert.deepEqual(parseFileLink("#/src/page.ts:12:5"), { "path": "src/page.ts", "start": { "line": 12, "column": 5 } });
});

test("a name with a colon or a space is still a path, and a link reads back as made", () => {
	assert.deepEqual(parseFileLink("#/notes/a:b.md:3"), { "path": "notes/a:b.md", "start": { "line": 3 } });
	assert.equal(fileLinkHash({ "path": "my notes/a#b.md", "start": { "line": 3 } }), "#/my%20notes/a%23b.md:3");
	assert.deepEqual(parseFileLink("#/my%20notes/a%23b.md:3"), { "path": "my notes/a#b.md", "start": { "line": 3 } });

	for (const link of [{ "path": "src/page.ts" }, { "path": "a.ts", "start": { "line": 1 }, "end": { "line": 4 } }, { "path": "a.ts", "start": { "line": 2, "column": 3 }, "end": { "line": 2, "column": 9 } }]) {
		assert.deepEqual(parseFileLink(fileLinkHash(link)), link);
	}
});

test("what isn't a link to a file is left alone: a Playground link, an empty path, a climb out", () => {
	for (const hash of ["", "#", "#/", "#code/v2/abc", "#src=x", "#/../secret", "#/a//b.ts", "#/a/./b.ts", "#/%E0%A4%A.ts"]) {
		assert.equal(parseFileLink(hash), undefined, hash);
	}
});

test("a selection makes the shortest link that says it", () => {
	const lines = () => 10;
	const at = (line, character) => ({ "line": line, "character": character });

	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 0), "end": at(11, 0) }, lines)), "#/a.ts:12", "a caret at a line's start is the line");
	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 4), "end": at(11, 4) }, lines)), "#/a.ts:12:5");
	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 0), "end": at(20, 0) }, lines)), "#/a.ts:12-20", "whole lines, ending at the next line's start");
	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 0), "end": at(19, 10) }, lines)), "#/a.ts:12-20", "whole lines, ending at the last one's end");
	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 0), "end": at(11, 10) }, lines)), "#/a.ts:12");
	assert.equal(fileLinkHash(linkOfSelection("a.ts", { "start": at(11, 4), "end": at(13, 1) }, lines)), "#/a.ts:12:5-14:2");
});
