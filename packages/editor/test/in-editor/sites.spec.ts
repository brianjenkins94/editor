// A program's fetch reaches a site that doesn't let a page read it (F-79): through the API, signed in, as Node's would,
// each address decided first.
import { expect, test } from "@playwright/test";

import { apiStandIn, TEST_API } from "./api-stand-in";
import { openEditor, openTerminal, READABLE_TERMINAL } from "./editor";

// (what it prints fits the terminal of a preview window's editor, five rows of 35: what scrolls off is gone from the page)
const PROGRAM = `import { get } from "node:https";

const login = await fetch("https://closed.example/login", { "method": "POST", "redirect": "manual", "body": new URLSearchParams({ "name": "ann" }) });
const cookie = login.headers.getSetCookie().map((each) => each.split(";")[0]).join("; ");

console.log(login.status, login.headers.get("location"), cookie);

const home = await (await fetch("https://closed.example/home", { "headers": { "cookie": cookie } })).text();

console.log(home, await fetch("https://closed.example/away").then(() => "followed", (error) => error.cause.code));

get("https://closed.example/home", (response) => {
	console.log("get", response.statusCode, JSON.stringify(response.headers["set-cookie"]));
	response.resume();
});
`;

function rule(verdict: string, starting: string) {
	return {
		"when": {
			"logicalType_id": "all",
			"predicates": [
				{ "target_id": "capability", "operator_id": "is", "argument": "net" },
				{ "target_id": "resource", "operator_id": "starts_with", "argument": starting }
			]
		},
		"then": [{ "action_id": verdict }]
	};
}

test("a program signs in to a site no page can read, and isn't led to one that's denied", async ({ page }) => {
	const files = {
		...READABLE_TERMINAL,
		"asks.mjs": PROGRAM,
		".silo/policy.json": JSON.stringify({ "version": 1, "rules": [rule("allow", "https://closed.example/"), rule("deny", "https://denied.example/")] })
	};
	const api = apiStandIn({
		"repositories": { "ann/app": { "files": files, "message": "First" } },
		"sites": {
			"POST https://closed.example/login": ({ body }) => ({
				"status": 302,
				"headers": [["location", "/home"], ["set-cookie", `session=${new URLSearchParams(body).get("name")}; Path=/; HttpOnly`], ["set-cookie", "a=b"]]
			}),
			"GET https://closed.example/home": ({ headers }) => ({ "headers": [["set-cookie", "seen=1"], ["set-cookie", "seen=2"]], "body": `home of ${headers.get("cookie") ?? "no one"}` }),
			"GET https://closed.example/away": () => ({ "status": 302, "headers": [["location", "https://denied.example/"]] })
		}
	});

	await page.route(`**${TEST_API}/**`, api.handle);

	const workbench = await openEditor(page, files, { "api": TEST_API });
	const { input, output } = await openTerminal(workbench);

	// Signed out, it says what would let it through.
	await input.pressSequentially("node asks.mjs\n");
	await expect(output).toContainText("lets a program reach it", { "timeout": 90_000 });

	const github = page.locator("icon-button[label^='GitHub']");

	await github.click({ "timeout": 30_000 });

	const connection = page.locator("[role=group][aria-label='GitHub']");

	await connection.locator("wa-button", { "hasText": "Sign in" }).click({ "timeout": 30_000 });
	await expect(connection).toContainText("Signed in as ann", { "timeout": 60_000 });

	// (signing in left the page, which came back to a workspace of its own)
	if (!await connection.isVisible()) {
		await github.click();
	}

	await connection.locator("wa-input input").fill("ann/app", { "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Load" }).click();
	await expect(workbench.getByRole("treeitem", { "name": "asks.mjs", "exact": true })).toBeVisible({ "timeout": 120_000 });

	const again = await openTerminal(workbench);

	await again.input.pressSequentially("node asks.mjs\n");
	await expect(again.output).toContainText("302 /home session=ann; a=b", { "timeout": 90_000 });
	await expect(again.output).toContainText("home of session=ann; a=b EACCES");
	await expect(again.output).toContainText("get 200 [\"seen=1\",\"seen=2\"]");
	expect(api.asked.filter((asked) => asked.includes("denied.example"))).toEqual([]);
});
