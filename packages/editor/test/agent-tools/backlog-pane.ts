// The workspace's records beside the editor (shell/backlog.tsx, F-68), and the tests a change needs in the Changes pane
// (shell/tests-needed.tsx, F-70).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/backlog-pane.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedSession } from "../architecture-harness";

const session = sharedSession("backlog-pane");
const write = async (path: string, content: string) => session.request("files.write", { "path": path, "content": content }, 30_000);
const record = (title: string, more = {}) => JSON.stringify({ "title": title, "why": `${title}, for the test.`, ...more }, null, 2) + "\n";

test("a feature's tests are run from the Backlog pane and its state follows, and its record opens in the editor", async () => {
	await write(".backlog/config.json", "{\n  \"prefixes\": { \"feature\": \"F\", \"decision\": \"D\" }\n}\n");
	await write(".backlog/features/F-1 - Adding.json", record("Adding", { "owns": ["pane/add.mjs", "pane/add.test.mjs"] }));
	await write(".backlog/features/F-2 - Dividing.json", record("Dividing", { "questions": [{ "id": "by-zero", "text": "What does dividing by zero come to?" }] }));
	await write("pane/add.mjs", "export const add = (one, other) => one + other;\n");
	await write("pane/other.mjs", "console.log(\"other\");\n");
	await write("pane/add.test.mjs", "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\n");

	// (the records are of what git tracks)
	await session.request("git.commit", { "message": "Adding" }, 60_000);

	const { page } = session;
	const pane = page.locator("titled-pane[heading=Backlog]");
	const feature = (id: string) => pane.locator(`[data-feature="${id}"]`);

	// The command opens it, at what's to do.
	await session.command("Backlog: Show");
	await feature("F-2").getByText("What does dividing by zero come to?").waitFor({ "timeout": 60_000 });

	await pane.getByText("All", { "exact": true }).click();
	await feature("F-1").waitFor();
	await pane.locator("wa-input input").fill("divid");
	assert.equal(await feature("F-1").count(), 0);
	await pane.locator("wa-input input").fill("");

	// What nothing has reached is said once something has run, as that run's evidence is kept, after the run is.
	const unreached = feature("F-1").getByText("no kept run has reached");

	await session.request("run.file", { "path": "pane/other.mjs" }, 60_000);
	await unreached.waitFor({ "timeout": 60_000 });

	// Run once, its test is known to be the feature's, and the pane has a Run for it without being asked again.
	await session.runTests(["pane/add.test.mjs"]);
	await feature("F-1").locator("heading-row wa-badge", { "hasText": "built" }).waitFor({ "timeout": 60_000 });
	await unreached.waitFor({ "state": "detached", "timeout": 60_000 });

	await write("pane/add.mjs", "export const add = (one, other) => one - other;\n");
	await feature("F-1").locator("wa-button", { "hasText": "Run" }).click();
	await feature("F-1").getByText("0 passed, 1 failed").waitFor({ "timeout": 60_000 });
	await feature("F-1").locator("heading-row wa-badge", { "hasText": "regressed" }).waitFor({ "timeout": 60_000 });

	await feature("F-1").getByText("F-1", { "exact": true }).click();
	await page.frameLocator("iframe[title=editor]").locator("body").waitFor();
	await session.workbench().locator(".tab.active", { "hasText": "F-1 - Adding.json" }).first().waitFor({ "timeout": 30_000 });
});

test("the Changes pane says which tests the change needs, and runs the ones that haven't run on it", async () => {
	const { page } = session;
	const row = page.locator("titled-pane[heading=Changes] activity-row");

	await page.locator("[title='Toggle changes panel']").first().click();
	await row.waitFor({ "timeout": 30_000 });
	await write("pane/add.mjs", "export const add = (one, other) => other + one;\n");
	await row.getByText("Tests it needs").click();

	const run = row.locator("wa-button", { "hasText": "Run the" });

	await run.waitFor({ "timeout": 60_000 });
	await run.click();
	await row.getByText("0 failed").waitFor({ "timeout": 90_000 });
	await run.waitFor({ "state": "detached", "timeout": 60_000 });
});
