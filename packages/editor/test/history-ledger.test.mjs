// The feature ledger in the editor (extensions/history/ledger-checks.ts), over a workspace's files as given: what's been
// decided about a file (`history.decisions`: the ledger's entries holding it, the docs' lines naming it under their
// headings) and `silo check`'s drift, each problem where Problems shows it (a removed feature its docs still name, at its
// file in the ledger; a file no feature owns, on that file). ledger.ts reads the files and shows the problems.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { ledgerFiles } from "@brianjenkins94/util/silo/ledger";

const { decisionsFor, driftOf } = await import("../extensions/history/ledger-checks.ts");

const LEDGER = {
	"Loading": {
		"status": "active",
		"why": "the core loads",
		"since": "2026-11-02",
		"paths": ["src/load.ts"]
	},
	"Notes on code": {
		"status": "removed",
		"why": "out until reintroduced",
		"since": "2026-11-02",
		"paths": ["src/notes.ts"]
	}
};
const TODAY = "2026-11-16";

/** A workspace's texts: the ledger, a doc and the code it's about, and `more`. */
function workspace(docs, more = {}, ledger = LEDGER) {
	return new Map(Object.entries({
		...Object.fromEntries(ledgerFiles(ledger)),
		"NEXT.md": docs,
		"src/load.ts": "export const load = 1;\n",
		...more
	}));
}

/** The ledger's files among a workspace's texts. */
const ledgerIn = (texts) => [...texts].filter(([path]) => path.startsWith(".silo/features/"));

/** Its drift, each problem by the file it's on. */
function problems(texts) {
	const placed = driftOf(ledgerIn(texts), new Set(texts.keys()), texts, new Map(), TODAY);

	return Map.groupBy(placed, (each) => each.path);
}

test("what's been decided about a file: the ledger's entries holding it, and the docs' lines naming it, under their headings", () => {
	const texts = workspace("# Next\n\n## Queue\n\n- src/load.ts reads the repository first.\n- Nothing about it here.\n");
	const decided = decisionsFor("/workspace/src/load.ts", ledgerIn(texts), texts);

	assert.equal(decided.target, "src/load.ts");
	assert.deepEqual(decided.ledger.map((entry) => entry.name), ["Loading"]);
	assert.deepEqual(decided.docs, [
		{
			"doc": "NEXT.md",
			"line": 5,
			"heading": "Queue",
			"text": "- src/load.ts reads the repository first."
		}
	]);
	assert.equal(decisionsFor(" ", ledgerIn(texts), texts), undefined, "nothing asked, nothing answered");
	// (a test file is its feature's too, by the feature's `tests`)
	const tested = workspace("", {}, { ...LEDGER, "Loading": { ...LEDGER.Loading, "tests": ["test/load.test.mjs"] } });

	assert.deepEqual(decisionsFor("test/load.test.mjs", ledgerIn(tested), tested).ledger.map((entry) => entry.name), ["Loading"]);
});

test("drift: a removed feature its docs still name is a problem on its file in the ledger, at its name", () => {
	const texts = workspace("# Next\n\nsrc/notes.ts is still described here.\n");
	const [problem, ...more] = problems(texts).get(".silo/features/notes-on-code.json") ?? [];

	assert.equal(more.length, 0);
	assert.match(problem.message, /^removed but documented: "Notes on code" was removed, and NEXT\.md still names it/u);
	assert.equal(problem.line, texts.get(".silo/features/notes-on-code.json").split("\n").findIndex((line) => line.includes("\"name\": \"Notes on code\"")));
});

test("drift: none when the docs don't name what was removed", () => {
	assert.equal(problems(workspace("# Next\n\nOnly src/load.ts here.\n")).size, 0);
});

test("a code file no feature owns, tests and scripts among them, is a problem on that file; what's built isn't", () => {
	const ledger = {
		...LEDGER,
		"Loading": { ...LEDGER["Loading"], "what": "Loads." }
	};
	const found = problems(workspace("# Next\n", { "src/stray.ts": "export const stray = 1;\n", "test/stray.test.mjs": "export const stray = 1;\n", "dist/built.js": "export const built = 1;\n" }, ledger));

	assert.match(found.get("src/stray.ts")?.[0]?.message ?? "", /^unowned file: src\/stray\.ts is owned by no feature/u);
	assert.equal(found.get("src/stray.ts")?.[0]?.line, 0);
	assert.equal(found.get("src/load.ts"), undefined, "owned by Loading");
	assert.match(found.get("test/stray.test.mjs")?.[0]?.message ?? "", /^unowned file: test\/stray\.test\.mjs/u);
	assert.equal(found.get("dist/built.js"), undefined, "built, not code to own");
	assert.equal(found.get(".silo/features/loading.json"), undefined);
});

test("a repository whose ledger declares no feature isn't held to owners", () => {
	assert.equal(problems(workspace("# Next\n", { "src/stray.ts": "export const stray = 1;\n" })).get("src/stray.ts"), undefined);
});

test("a file two features own is theirs when the last run's reach shows each one's tests running it, and otherwise owned twice", () => {
	const ledger = {
		"Loading": { ...LEDGER.Loading, "what": "Loads.", "paths": ["src/load.ts", "src/shared.ts"], "tests": ["test/load.test.mjs"] },
		"Saving": { "status": "active", "why": "it saves", "since": "2026-11-02", "what": "Saves.", "paths": ["src/shared.ts"], "tests": ["test/save.test.mjs"] }
	};
	const texts = workspace("", { "src/shared.ts": "export const shared = 1;\n", "test/load.test.mjs": "", "test/save.test.mjs": "" }, ledger);
	const record = (ran) => JSON.stringify({ "version": 2, "at": TODAY, "tests": [{ "file": "test/load.test.mjs", "name": "loads" }, { "file": "test/save.test.mjs", "name": "saves" }], "files": { "src/shared.ts": ran } });
	const twice = (reach) => driftOf(ledgerIn(texts), new Set(texts.keys()), texts, new Map(), TODAY, reach).filter((each) => each.check === "owned twice").map((each) => each.message.split(" — ")[0]);

	assert.deepEqual(twice(record([0, 1])), []);
	assert.deepEqual(twice(record([0])), ["owned twice: src/shared.ts is owned by \"Loading\" and \"Saving\", and no test of \"Saving\" ran it"]);
	assert.deepEqual(twice(undefined), ["owned twice: src/shared.ts is owned by \"Loading\" and \"Saving\", and no test's coverage shows it run"]);
});

test("a feature whose tests run more of another area's code than its own's is misplaced, at its entry; one with no area says so", () => {
	const ledger = {
		"Loading": { ...LEDGER.Loading, "what": "Loads.", "area": "Reading", "paths": ["src/load.ts"], "tests": ["test/load.test.mjs"] },
		"Saving": { "status": "active", "why": "it saves", "since": "2026-11-02", "what": "Saves.", "area": "Writing", "paths": ["src/save.ts"], "tests": ["test/save.test.mjs"] }
	};
	const texts = workspace("", { "src/load.ts": "", "src/save.ts": "", "test/load.test.mjs": "", "test/save.test.mjs": "" }, ledger);
	const lines = (count) => Object.fromEntries(Array.from({ "length": count }, (_, line) => [String(line + 1), [1]]));
	const reach = JSON.stringify({ "version": 3, "at": TODAY, "tests": [{ "file": "test/load.test.mjs", "name": "loads" }, { "file": "test/save.test.mjs", "name": "saves" }], "files": { "src/load.ts": lines(25), "src/save.ts": lines(3) } });
	const areas = (files, reached) => driftOf(files, new Set(texts.keys()), texts, new Map(), TODAY, reached).filter((each) => each.check === "misplaced" || each.check === "no area");
	const [misplaced] = areas(ledgerIn(texts), reach);

	assert.equal(misplaced.message.split(" — ")[0], "misplaced: \"Saving\" is in Writing, and its tests run more of Reading's code (25 statements few features' tests ran, to 3 of Writing's)");
	assert.equal(misplaced.path, ".silo/features/saving.json");
	assert.match(texts.get(".silo/features/saving.json").split("\n")[misplaced.line], /"name": "Saving"/u);
	assert.deepEqual(areas(ledgerIn(texts), undefined), [], "without a record, nothing to tell");

	const { area: _, ...unplaced } = ledger.Saving;

	assert.deepEqual(areas([...ledgerFiles({ ...ledger, "Saving": unplaced })], undefined).map((each) => each.message.split(" — ")[0]), ["no area: \"Saving\" is in no area"]);
});

test("the ledger's own files: one that isn't a feature's decision, and one not where its name says, each a problem on that file", () => {
	const texts = workspace("# Next\n", { ".silo/features/stray.json": "not json", ".silo/features/old-name.json": "{ \"name\": \"Saving\", \"status\": \"active\", \"why\": \"w\", \"since\": \"2026-11-02\" }\n" });
	const found = problems(texts);

	assert.match(found.get(".silo/features/stray.json")?.[0]?.message ?? "", /^unreadable feature: \.silo\/features\/stray\.json isn't a feature's decision: it isn't JSON/u);
	assert.match(found.get(".silo/features/old-name.json")?.[0]?.message ?? "", /^misnamed feature: \.silo\/features\/old-name\.json holds "Saving", whose file is \.silo\/features\/saving\.json/u);
});
