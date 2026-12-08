// A package from npm in the editor (F-48): its files read from its pinned version's tarball, as a clone's node_modules
// would hold them, so its types check what's imported from it. Runs in the editor: Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile } from "./editor.mjs";

test("a package's types check what's imported from it, as in a clone", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": JSON.stringify({ "name": "minutes", "type": "module", "dependencies": { "ms": "^2" }, "devDependencies": { "@types/ms": "^2" } }, undefined, 2) + "\n",
		"index.ts": "import ms from \"ms\";\n\nconst minute: string = ms(\"1m\");\n\nconsole.log(minute);\n"
	});

	await openFile(workbench, "index.ts");
	await codeOf(workbench).press("Control+Shift+M");

	// (ms returns a number, as its declarations say: without them it would be any, and nothing would be wrong)
	await expect(workbench.locator(".markers-panel")).toContainText("Type 'number' is not assignable to type 'string'.", { "timeout": 60_000 });
});
