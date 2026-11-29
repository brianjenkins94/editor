// The Tasks view's reading and writing (workbench/work-tasks.ts): each task in its state, the doing first; a claim set or
// taken off, the file otherwise as it was; a new task's id from its title, apart from those taken.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { newTaskText, taskAnswer, taskIdOf, taskRows, testFileOf, testTitleOf, withClaim } from "../workbench/work-tasks.ts";

const TEST = "test/a.test.mjs#adds › twice";

function standing(id, verdict) {
	return {
		"id": id,
		"runs": 1,
		"last": {
			"verdict": verdict,
			"run": "r",
			"commit": "c",
			"at": "2026-11-29"
		},
		"flakes": 0,
		"streak": { "verdict": verdict, "runs": 1 }
	};
}

const json = (task) => JSON.stringify(task, null, 2) + "\n";

test("each task in its state, the doing first and the unreadable before them; done from its tests' latest runs", () => {
	const texts = new Map([
		[
			"later",
			json({ "title": "Later", "claim": "held" })
		],
		[
			"shown",
			json({
				"title": "Shown",
				"criteria": [
					{
						"says": "it adds",
						"tests": [TEST]
					}
				]
			})
		],
		[
			"next",
			json({
				"title": "Next",
				"blockedBy": ["shown"]
			})
		],
		[
			"now",
			json({ "title": "Now", "claim": "doing" })
		],
		["broken", "{"]
	]);

	assert.deepEqual(taskRows(texts, []).map((row) => [row.id, row.status?.state ?? "unreadable"]), [
		["broken", "unreadable"],
		["now", "doing"],
		["shown", "ready"],
		["next", "blocked"],
		["later", "held"]
	]);
	assert.deepEqual(taskRows(texts, [
		standing(TEST, "pass")
	]).map((row) => [row.id, row.status?.state ?? "unreadable"]), [
		["broken", "unreadable"],
		["now", "doing"],
		["next", "ready"],
		["shown", "done"],
		["later", "held"]
	], "its test passing makes it done, and what waited on it ready");
	assert.equal(taskRows(texts, [
		standing(TEST, "fail")
	]).find((row) => row.id === "shown").status.criteria[0].tests[0].verdict, "fail");
});

test("a claim set, changed or taken off, with the day it was; the rest of the file as it was", () => {
	const text = json({
		"title": "Some work",
		"feature": "Adding",
		"claim": "held",
		"since": "2026-11-01"
	});

	assert.equal(withClaim(text, "doing", "2026-11-29"), json({
		"title": "Some work",
		"feature": "Adding",
		"claim": "doing",
		"since": "2026-11-29"
	}));
	assert.equal(withClaim(text, undefined, "2026-11-29"), json({ "title": "Some work", "feature": "Adding", "since": "2026-11-29" }));
	assert.equal(withClaim(json({ "title": "Unclaimed" }), "dropped", "2026-11-29"), json({ "title": "Unclaimed", "claim": "dropped", "since": "2026-11-29" }));
});

test("a new task's id is its title's first words, apart from those taken; its file says what it serves", () => {
	assert.equal(taskIdOf("Make the Tasks view: list, claim & run!", new Set()), "make-the-tasks-view-list-claim");
	assert.equal(taskIdOf("Fix it", new Set(["fix-it", "fix-it-2"])), "fix-it-3");
	assert.equal(taskIdOf("¿…?", new Set()), "task");
	assert.equal(newTaskText("Fix it", "Adding", "2026-11-29"), json({ "title": "Fix it", "feature": "Adding", "since": "2026-11-29" }));
	assert.equal(newTaskText("Fix it", undefined, "2026-11-29"), json({ "title": "Fix it", "since": "2026-11-29" }));
	assert.equal(testFileOf(TEST), "test/a.test.mjs");
	assert.equal(testTitleOf(TEST), "adds › twice");
});

test("what the tasks tools answer: the view's rows as data, with the summary, narrowed to a state if asked", () => {
	const rows = taskRows(new Map([
		["shown", json({ "title": "Shown", "feature": "Adding", "claim": "doing", "criteria": [{ "says": "it adds", "tests": [TEST] }] })],
		["next", json({ "title": "Next", "blockedBy": ["shown"] })],
		["broken", "{"]
	]), []);

	assert.deepEqual(taskAnswer(rows), {
		"summary": "Tasks: 1 doing, 1 blocked.",
		"tasks": [
			{ "id": "broken", "unreadable": rows[0].unreadable },
			{ "id": "shown", "title": "Shown", "feature": "Adding", "claim": "doing", "state": "doing", "waitingOn": [], "criteria": [{ "says": "it adds", "tests": [{ "id": TEST, "verdict": "not run" }], "met": false }] },
			{ "id": "next", "title": "Next", "blockedBy": ["shown"], "state": "blocked", "waitingOn": ["shown"], "criteria": [] }
		]
	});
	assert.deepEqual(taskAnswer(rows, "blocked").tasks.map((task) => task.id), ["next"]);
	assert.equal(taskAnswer(rows, "blocked").summary, "Tasks: 1 doing, 1 blocked.", "the summary is of them all");
});
