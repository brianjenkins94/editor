/**
 * What contrib/ shows an extension can add from outside the editor, loaded as anyone's is (`?extension=`, here the site's
 * extensions.json, answered by a route): a pane of its own beside the Margin, which changes the code and follows it, and a
 * view that draws the file.
 *
 * Needs contrib/ built (`npm run build` there), as the workflow builds every package.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/workbench/contrib.ts
 */
import { strict as assert } from "node:assert";
import { after, test } from "node:test";

import { serveExtension } from "../../../../contrib/dev";
import { sharedSession } from "../architecture-harness";

const extension = await serveExtension(0);
const session = sharedSession("contrib", {
	"prepare": async function(context) {
		await context.route("**/extensions.json", async (route) => route.fulfill({ "json": [extension.address] }));
	}
});

after(() => {
	extension.close();
});

// The file open, and its code as it's drawn. (VS Code draws a space as a no-break one)
async function opened() {
	await session.request("files.write", { "path": "dozer.ts", "content": "const speed = 12;\nconst named = \"dozer\";\n\nexport const lives = 3;\n" }, 30_000);
	await session.workbench().locator("[role='treeitem'][aria-label='dozer.ts']").dblclick();

	return async () => (await session.workbench().locator(".editor-instance .view-lines").first().innerText()).replaceAll("\u00a0", " ");
}

test("a pane from an extension outside the editor is a tab beside the Margin, changes the code and follows it", async () => {
	const code = await opened();
	const workbench = session.workbench();

	await workbench.locator("pane-tabs wa-radio", { "hasText": "Numbers" }).click({ "timeout": 30_000 });

	const speed = workbench.locator("[data-item='speed']");
	const field = speed.locator("wa-input input");

	await speed.waitFor({ "timeout": 30_000 });
	assert.deepEqual(await workbench.locator("[data-item]").evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset["item"])), ["speed", "lives"]);
	assert.equal(await field.inputValue(), "12");

	await speed.getByText("+1", { "exact": true }).click();
	await session.eventually("the code one more", async () => (await code()).includes("const speed = 13;"));
	await session.eventually("the pane following it", async () => await field.inputValue() === "13");

	await field.fill("fast");
	await field.press("Enter");
	await speed.getByText("\"fast\" isn't a number.").waitFor({ "timeout": 10_000 });
	assert.match(await code(), /const speed = 13;/u);

	await field.fill("40");
	await field.press("Enter");
	await session.eventually("the code as typed", async () => (await code()).includes("const speed = 40;"));
	assert.match(await code(), /export const lives = 3;/u);
});

test("a view from an extension outside the editor draws the file", async () => {
	await opened();
	await session.command("View: Reopen Editor With...");
	await session.workbench().locator(".quick-input-list .monaco-list-row", { "hasText": "Rendered (contrib)" }).click();
	await session.eventually("the file drawn", async () => {
		for (const frame of session.page.frames()) {
			if (await frame.locator("pre", { "hasText": "const named = \"dozer\"" }).count().catch(() => 0) > 0) {
				return true;
			}
		}

		return false;
	}, 60_000);
});
