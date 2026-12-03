// The Work view's findings (workbench/work.ts): silo's problems in Problems read back as findings, each on the feature whose
// file in the ledger it's on, or on none when it's on another file.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { findingsOf, testFileOf, testTitleOf } from "../workbench/work.ts";

const FEATURES = new Map([[".silo/features/adding.json", "Adding"], [".silo/features/say-hi.json", "Say \"hi\""]]);

test("a problem in Problems is a finding: its check and both ways out, on the feature whose file it's on, or on none", () => {
	const said = (check, message) => `${check}: ${message} — change the code: test it; or the decision: say why`;

	assert.deepEqual(findingsOf([
		{ "path": ".silo/features/adding.json", "line": 2, "check": "misplaced", "message": said("misplaced", "\"Adding\" is in Math — and more") },
		{ "path": ".silo/features/say-hi.json", "line": 2, "check": "no area", "message": said("no area", "\"Say \\\"hi\\\"\" is in no area") },
		{ "path": "src/stray.ts", "line": 0, "check": "unowned file", "message": said("unowned file", "src/stray.ts is owned by no feature") },
		{ "path": ".silo/features/stray.json", "line": 0, "check": "odd", "message": "not as silo says one" }
	], FEATURES), [
		{ "check": "misplaced", "entry": "Adding", "message": "\"Adding\" is in Math — and more", "code": "test it", "decision": "say why" },
		{ "check": "no area", "entry": "Say \"hi\"", "message": "\"Say \\\"hi\\\"\" is in no area", "code": "test it", "decision": "say why" },
		{ "check": "unowned file", "message": "src/stray.ts is owned by no feature", "code": "test it", "decision": "say why" },
		{ "check": "odd", "message": "not as silo says one", "code": "", "decision": "" }
	]);
	assert.equal(testFileOf("test/a.test.mjs#adds › twice"), "test/a.test.mjs");
	assert.equal(testTitleOf("test/a.test.mjs#adds › twice"), "adds › twice");
});
