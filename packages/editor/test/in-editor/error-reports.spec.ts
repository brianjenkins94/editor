// An error of the editor's own is sent to the API and said with its id (shell/error-reports.ts, F-122), and one of a
// program's is the person's: it isn't. The API is stood in for (page.route). Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { apiStandIn, TEST_API } from "./api-stand-in";
import { openEditor, openFile, runCommand } from "./editor";

test("an error in the editor is reported once, and shown with the id to quote, and a program's is told to no one", async ({ page }) => {
	const api = apiStandIn();
	const reports = [];

	await page.route(`**${TEST_API}/**`, async (route, request) => {
		if (!request.url().endsWith(`${TEST_API}/errors`)) {
			return api.handle(route, request);
		}

		reports.push(JSON.parse(request.postData()));

		return route.fulfill({ "status": 200, "json": { "id": `E-TEST-000${String(reports.length)}` } });
	});

	const workbench = await openEditor(page, { "throws.ts": "console.log(\"about to\");\nPromise.reject(new Error(\"the program's own\"));\n" }, { "api": TEST_API });

	await openFile(workbench, "throws.ts");
	await runCommand(workbench, "Editor: Run File");
	await expect(workbench.locator(".part.panel")).toContainText("the program's own", { "timeout": 60_000 });

	// (the same one twice, as a thing that fails on a timer does)
	await page.evaluate(() => {
		for (const wait of [0, 200]) {
			setTimeout(() => { throw new TypeError("the shell's own"); }, wait);
		}
	});

	const notice = workbench.locator(".notification-toast");

	await expect(notice.getByText("reported as E-TEST-0001")).toBeVisible({ "timeout": 30_000 });

	await workbench.locator("body").evaluate(() => {
		setTimeout(() => { throw new RangeError("the workbench's own"); }, 0);
	});
	await expect(notice.getByText("reported as E-TEST-0002")).toBeVisible({ "timeout": 30_000 });

	expect(reports.map(({ name, source }) => [name, source])).toEqual([["TypeError", "shell"], ["RangeError", "workbench"]]);
	expect(reports[0].message).toContain("the shell's own");
	expect(reports[0].stack).toContain("TypeError: the shell's own");
	expect(reports[0].release).toMatch(/^[\w.-]{1,40}$/u);
	expect(reports[0].breadcrumbs).toContain("run.started");
});
