// The Work view's findings (workbench/work.ts): silo's problems in Problems read back as findings, each on the ledger entry
// it's placed at, or on none when it's on a file; and where each entry starts in the ledger.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { entryLines, findingsOf, testFileOf, testTitleOf } from "../workbench/work.ts";

const LEDGER = JSON.stringify({
	"$version": 1,
	"Adding": { "status": "active", "why": "w" },
	"Say \"hi\"": { "status": "planned", "why": "w" }
}, null, 2) + "\n";

test("each entry's line in the ledger, by name, a quoted name read as written", () => {
	assert.deepEqual([
		...entryLines(LEDGER)
	], [
		[2, "Adding"],
		[6, "Say \"hi\""]
	]);
});

test("a problem in Problems is a finding: its check and both ways out, on the entry it's at, or on none on a file", () => {
	const said = (check, message) => `${check}: ${message} — change the code: test it; or the decision: say why`;

	assert.deepEqual(findingsOf([
		{
			"path": ".silo/features.json",
			"line": 2,
			"check": "misplaced",
			"message": said("misplaced", "\"Adding\" is in Math — and more")
		},
		{
			"path": ".silo/features.json",
			"line": 7,
			"check": "no area",
			"message": said("no area", "\"Say \\\"hi\\\"\" is in no area")
		},
		{
			"path": "src/stray.ts",
			"line": 0,
			"check": "unowned file",
			"message": said("unowned file", "src/stray.ts is owned by no feature")
		},
		{
			"path": ".silo/features.json",
			"line": 0,
			"check": "odd",
			"message": "not as silo says one"
		}
	], ".silo/features.json", LEDGER), [
		{
			"check": "misplaced",
			"entry": "Adding",
			"message": "\"Adding\" is in Math — and more",
			"code": "test it",
			"decision": "say why"
		},
		{
			"check": "no area",
			"entry": "Say \"hi\"",
			"message": "\"Say \\\"hi\\\"\" is in no area",
			"code": "test it",
			"decision": "say why"
		},
		{
			"check": "unowned file",
			"message": "src/stray.ts is owned by no feature",
			"code": "test it",
			"decision": "say why"
		},
		{
			"check": "odd",
			"message": "not as silo says one",
			"code": "",
			"decision": ""
		}
	]);
	assert.equal(testFileOf("test/a.test.mjs#adds › twice"), "test/a.test.mjs");
	assert.equal(testTitleOf("test/a.test.mjs#adds › twice"), "adds › twice");
});
