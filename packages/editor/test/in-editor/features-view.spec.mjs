/**
 * Features and tests (workbench/features-view.tsx), as a person has them: the ledger's features with their test files under
 * them, each saying what kind it is, and once run, when it passed and failed, how long it takes, its effects, and if it can't run
 * beside the others, why; and how its tests have come out over the runs .silo/runs keeps (each test run's entry, with its
 * tests). Runs in the editor: test/in-editor.mjs.
 */
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, openTerminal, READABLE_TERMINAL, retype, runCommand } from "./editor.mjs";

const entry = (what, tests) => ({ "status": "active", "why": what, "since": "2026-11-04", "what": what, ...tests === undefined ? {} : { "tests": tests } });
const unit = (body) => `import assert from "node:assert/strict";\nimport * as fs from "node:fs";\nimport { test } from "node:test";\n\n${body}\n`;
const LEDGER = {
	"Adding": entry("Adds.", ["add.test.mjs"]),
	"Adding too": entry("Adds, again.", ["again.test.mjs"]),
	// (math.mjs its code: how much of it the tests here ran)
	"Multiplying": { ...entry("Multiplies.", ["times.test.mjs"]), "paths": ["math.mjs"] },
	"Breaking": entry("Fails on purpose.", ["break.test.mjs"]),
	"Not parsing": entry("A test file with a syntax error.", ["broken.test.mjs"]),
	"Nothing yet": entry("Has no tests."),
	"Viewing": entry("A suite and a spec.", ["suite.mjs", "view.spec.mjs"]),
	"Writing": entry("Two tests on one file.", ["one.test.mjs", "two.test.mjs"]),
	// (asks.mjs its code: what it can do, and its test's run not doing it)
	"Growing": { ...entry("A test that comes to write.", ["grow.test.mjs"]), "paths": ["asks.mjs"] },
	"Gone": { "status": "removed", "why": "out", "since": "2026-11-04", "what": "Was here." }
};
const rule = (capability, resource) => ({ "when": { "logicalType_id": "all", "predicates": [{ "target_id": "capability", "operator_id": "is", "argument": capability }, { "target_id": "resource", "operator_id": "matches", "argument": resource }] }, "then": [{ "action_id": "allow" }] });
const WRITES = "test(\"writes\", () => {\n\tfs.writeFileSync(\"/workspace/shared.txt\", \"x\");\n\tassert.ok(fs);\n});";
const files = {
	...READABLE_TERMINAL,
	".silo/features.json": JSON.stringify(LEDGER, null, 2) + "\n",
	// (one rule these tests use, one none does: what's confirmed by running, and what isn't)
	".silo/policy.json": JSON.stringify({ "version": 1, "rules": [rule("fs:write", "/workspace/*"), rule("net", "https://nobody.example/*")] }, null, 2) + "\n",
	"grow.test.mjs": unit("test(\"grows\", () => {\n\tassert.ok(fs);\n});"),
	"math.mjs": "export function add(one, other) {\n\treturn one + other;\n}\n\nexport function times(one, other) {\n\treturn one * other;\n}\n",
	"add.test.mjs": unit("import { add } from \"./math.mjs\";\n\ntest(\"adds\", () => {\n\tassert.equal(add(1, 1), 2);\n});"),
	"again.test.mjs": unit("import { add } from \"./math.mjs\";\n\ntest(\"adds again\", () => {\n\tassert.equal(add(2, 2), 4);\n});"),
	"times.test.mjs": unit("import { times } from \"./math.mjs\";\n\ntest(\"times\", () => {\n\tassert.equal(times(2, 2), 4);\n});"),
	"break.test.mjs": unit("test(\"keeps\", () => {\n\tassert.ok(true);\n});\n\ntest(\"breaks\", () => {\n\tassert.equal(1, 2);\n});"),
	"broken.test.mjs": unit("test(\"never runs\", () => {\n\tassert.ok(true);\n});\n});"),
	"suite.mjs": "import { startSession } from \"./architecture-harness.mjs\";\n",
	"view.spec.mjs": "import { test } from \"@playwright/test\";\n",
	"one.test.mjs": unit(WRITES),
	"two.test.mjs": unit(WRITES),
	"aloud.mjs": "const said = 1 + 1;\nconsole.log(\"said \" + said);\n",
	// (code that could make the call the unused rule allows, though no test reaches it)
	"asks.mjs": "export async function ask() {\n\treturn fetch(\"https://nobody.example/question\");\n}\n"
};

test("each feature's tests, what kind they are, run from there, how they came out, and which can't run in parallel", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const row = (text) => workbench.locator(".fv-table tbody tr", { "hasText": text });
	const run = async (file) => row(file).locator(`wa-button[aria-label='Run ${file}']`).click();

	await runCommand(workbench, "Features and Tests: Show");

	// By feature, each file saying what it is; a feature with no tests isn't shown until asked for.
	await expect(row("add.test.mjs")).toContainText("unit", { "timeout": 30_000 });
	await expect(row("add.test.mjs")).toContainText("not run");
	await expect(row("view.spec.mjs")).toContainText("UI spec");
	await expect(row("Nothing yet")).toHaveCount(0);
	await expect(row("Gone")).toHaveCount(0);

	// What runs from outside says so, in the column that's otherwise quiet, and has no button.
	await expect(row("suite.mjs")).toContainText("browser suite");
	await expect(row("suite.mjs")).toContainText("started from outside");
	await expect(row("suite.mjs").locator("wa-button")).toHaveCount(0);
	await expect(row("add.test.mjs").locator("wa-badge")).toHaveCount(0);

	// A feature's own code that no test has loaded says so; and what its code can do, that no run of its tests did.
	await expect(row("Multiplying")).toContainText("1 file no test loads");
	await expect(row("Growing")).toContainText("can net");
	await expect(row("Growing")).toContainText("net not in its tests' runs");

	// Run: when it passed, and how long.
	await run("add.test.mjs");
	await expect(row("add.test.mjs").locator("wa-relative-time")).toHaveCount(1, { "timeout": 60_000 });
	await expect(row("add.test.mjs")).not.toContainText("not run");
	// (its run's entry in .silo/runs, with its test: how it's come out over the runs kept there)
	await expect(row("add.test.mjs")).toContainText("1 run green", { "timeout": 30_000 });
	// (and the code it ran, of a feature's: add's half of math.mjs, not times')
	await expect(row("Multiplying")).toContainText("50% of its code run", { "timeout": 30_000 });
	await expect(row("Multiplying")).not.toContainText("no test loads");
	// (math.mjs is Multiplying's, run by Adding's test: shared, whatever its one owner)
	await expect(row("Multiplying")).toContainText("1 file other features' tests run");

	// One that fails says so on its feature, and when; opened, each test.
	await run("break.test.mjs");
	await expect(row("Breaking")).toContainText("1 failing", { "timeout": 60_000 });
	await expect(row("break.test.mjs").locator("wa-badge", { "hasText": "1 failing" })).toHaveCount(1, { "timeout": 30_000 });
	await row("break.test.mjs").locator(".fv-toggle").click();
	await expect(row("keeps")).toBeVisible();
	await expect(row("breaks")).toContainText("fail");

	// One that can't run its tests has failed too, with no test to say so: it says why.
	await run("broken.test.mjs");
	await expect(row("Not parsing")).toContainText("1 failing", { "timeout": 60_000 });
	await row("broken.test.mjs").locator(".fv-toggle").click();
	await expect(row("Declaration or statement expected")).toContainText("broken.test.mjs:");

	// How much each reaches, and how much only it does.
	await run("times.test.mjs");
	await expect(row("times.test.mjs")).toContainText(/\d+ lines · \d+ only here/u, { "timeout": 60_000 });
	// (times' half of math.mjs too, now: all of it, counted over each test file's last run)
	await expect(row("Multiplying")).toContainText("100% of its code run", { "timeout": 30_000 });
	await run("again.test.mjs");
	await expect(row("again.test.mjs")).toContainText("nothing only here", { "timeout": 60_000 });
	await expect(row("add.test.mjs")).toContainText("nothing only here");

	// What's changed that no test here checks says so, and what every test runs under: this workspace has no commit yet,
	// so all of it has changed. math.mjs, run by those tests, isn't among it.
	const unchecked = workbench.locator(".fv > .wa-caption-s", { "hasText": "No test here runs:" });

	await expect(unchecked).toHaveAttribute("title", /\nsuite\.mjs\n/u, { "timeout": 30_000 });
	await expect(unchecked).not.toHaveAttribute("title", /math\.mjs/u);
	await expect(workbench.locator(".fv > .wa-caption-s", { "hasText": "Changed, under every test:" })).toContainText(".silo/policy.json");

	// A save touches what reached that file, not what didn't, and they run from there.
	await openFile(workbench, "math.mjs");
	await codeOf(workbench).pressSequentially("// ");
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(row("add.test.mjs")).toContainText("touched", { "timeout": 30_000 });
	await expect(row("break.test.mjs")).not.toContainText("touched");

	const touched = workbench.locator("wa-button[aria-label='Run touched']");

	await touched.click();
	await expect(touched).toHaveCount(0, { "timeout": 60_000 });
	await expect(row("add.test.mjs")).not.toContainText("touched");
	// (math.mjs's first line commented out, add.test.mjs didn't load this time: its file failed, as a whole, in its runs)
	await expect(row("add.test.mjs").locator("wa-badge", { "hasText": "1 failing" })).toHaveCount(1, { "timeout": 30_000 });
	await expect(row("add.test.mjs").locator("[title*='add.test.mjs#: fail']")).toHaveCount(1);

	// Two that write one file: each says it can't run in parallel, and why.
	await run("one.test.mjs");
	await expect(row("one.test.mjs").locator("wa-badge", { "hasText": "fs:write" })).toHaveCount(1, { "timeout": 60_000 });
	// (and opened, each of its tests says what it did, on its own row)
	await row("one.test.mjs").locator(".fv-toggle").click();
	await expect(row(/^writes/u).locator("wa-badge", { "hasText": "fs:write" })).toHaveCount(1, { "timeout": 30_000 });
	await run("two.test.mjs");
	await expect(row(/^\S+ two\.test\.mjs/u)).toContainText("writes /workspace/shared.txt, which one.test.mjs writes", { "timeout": 60_000 });
	await expect(row(/^\S+ one\.test\.mjs/u)).toContainText("writes /workspace/shared.txt, which two.test.mjs writes");
	// (and the test that does it, on its own row)
	await expect(row(/^writes/u)).toContainText("writes /workspace/shared.txt");

	// A test that comes to use something says so, on its row.
	await run("grow.test.mjs");
	await expect(row("grow.test.mjs").locator("wa-relative-time")).toHaveCount(1, { "timeout": 60_000 });
	await expect(row("grow.test.mjs")).not.toContainText("new");
	await openFile(workbench, "grow.test.mjs");
	await retype(workbench, "import * as fs from \"node:fs\"; import { test } from \"node:test\"; test(\"grows\", () => { fs.writeFileSync(\"/workspace/grown.txt\", \"x\"); });");
	await run("grow.test.mjs");
	await expect(row("grow.test.mjs").locator("wa-badge", { "hasText": "1 new" })).toHaveCount(1, { "timeout": 60_000 });

	// And an allow rule no run has used is a problem, on the rule, saying which code could still make the call; one a run has
	// used isn't. A person takes it out.
	await runCommand(workbench, "View: Focus Problems");
	// (filtered to it: the list draws only the rows it has room for)
	await workbench.locator(".viewpane-filter input").fill("No test run");

	const unused = workbench.locator(".markers-panel .monaco-list-row", { "hasText": "No test run has used this allow rule" });

	await expect(unused).toHaveCount(1, { "timeout": 30_000 });
	// (and whether the code could still make the call: here it could, untested)
	await expect(unused).toContainText("but asks.mjs can make the call");
	await unused.dblclick();
	await codeOf(workbench).press("ControlOrMeta+.");
	await workbench.locator(".action-widget .action-item, .action-widget .monaco-list-row", { "hasText": "Take this rule out" }).first().click({ "timeout": 15_000 });
	await expect(workbench.locator(".editor-instance .view-lines")).not.toContainText("nobody.example", { "timeout": 15_000 });
	await codeOf(workbench).press("ControlOrMeta+s");
	await expect(unused).toHaveCount(0, { "timeout": 30_000 });

	// A file gone takes its problems with it, deleted from the terminal too, which no editor closing says: math.mjs's, its
	// first line commented out above, so it doesn't parse (capability-findings.spec: a call's).
	const filter = workbench.locator(".viewpane-filter input");
	const unparsed = workbench.locator(".markers-panel .monaco-list-row", { "hasText": "math.mjs" });

	await filter.fill("BABLR can't parse");
	await expect(unparsed).toHaveCount(1, { "timeout": 30_000 });

	const { input } = await openTerminal(workbench);

	await input.pressSequentially("rm math.mjs\n");
	await runCommand(workbench, "View: Focus Problems");
	await expect(unparsed).toHaveCount(0, { "timeout": 30_000 });
	await filter.fill("");

	// And a run of yours after these is what the Debug Console shows, not the first of theirs: they never opened it, and
	// over a run that ended before it was opened, it shows the first session it has (extensions/tsval/live-run.ts).
	await openFile(workbench, "aloud.mjs");
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".notes-margin-cell", { "hasText": "said =" })).toContainText("2", { "timeout": 60_000 });
	// (opened, not found open: VS Code opens it on a window's first debug session only, and this editor may have had one)
	await runCommand(workbench, "Debug Console: Focus on Debug Console View");
	await expect(workbench.locator(".repl .output", { "hasText": "said 2" }).first()).toBeVisible({ "timeout": 30_000 });
});

test("the filter finds a feature by its name or what it's for, or a test file by its path", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const feature = (name) => workbench.locator(".fv-table tbody tr.fv-feature", { "hasText": name });
	const row = (text) => workbench.locator(".fv-table tbody tr", { "hasText": text });
	const filter = workbench.locator("wa-input[aria-label='Filter features and tests'] input");

	await runCommand(workbench, "Features and Tests: Show");
	await expect(row("add.test.mjs")).toHaveCount(1, { "timeout": 30_000 });

	// A test file by its path: its feature, and only that file.
	await filter.fill("times");
	await expect(feature("Multiplying")).toHaveCount(1);
	await expect(workbench.locator(".fv-table tbody tr.fv-feature")).toHaveCount(1);

	// A feature by what it's for: all its files.
	await filter.fill("two tests on one file");
	await expect(feature("Writing")).toHaveCount(1);
	await expect(row("one.test.mjs")).toHaveCount(1);
	await expect(row("two.test.mjs")).toHaveCount(1);

	// One file of a feature's two: that one.
	await filter.fill("two.test");
	await expect(row("two.test.mjs")).toHaveCount(1);
	await expect(row("one.test.mjs")).toHaveCount(0);

	// Nothing: every feature with tests again.
	await filter.fill("");
	await expect(feature("Adding")).toHaveCount(2);
	await expect(feature("Nothing yet")).toHaveCount(0);
});
