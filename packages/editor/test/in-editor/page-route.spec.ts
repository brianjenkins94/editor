// `page.route` and `context.route` in a spec run by Run File against the preview that's open (packages/playwright's route.ts,
// shell/preview-routes.ts, the service worker's routedFirst): the app's requests its routes match are theirs to answer (one
// to its own server fulfilled with JSON, one to another site fulfilled before anyone's asked whether it may go, one
// aborted, one a file's), and what no route matches goes where it was going. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor, openFile, openTerminal, READABLE_TERMINAL, runCommand } from "./editor";

const files = {
	...READABLE_TERMINAL,
	"pwapp/index.html": "<!doctype html><html><body><button>not yet</button><output></output><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n",
	"pwapp/filed.txt": "from a file",
	"pwapp/real.txt": "real",
	"pwapp/src/main.ts": [
		"const button = document.querySelector(\"button\")!;",
		"const text = async (url: string) => fetch(url).then(async (response) => (response.ok ? response.text() : \"status \" + String(response.status)), () => \"failed\");",
		"",
		"button.textContent = \"ready\";",
		"button.addEventListener(\"click\", async () => {",
		"\tconst said = await Promise.all([text(\"/api/greeting\"), text(\"https://api.example.invalid/weather\"), text(\"/real.txt\"), text(\"/blocked\"), text(\"/filed\")]);",
		"",
		"\tdocument.querySelector(\"output\")!.textContent = said.join(\" | \");",
		"});",
		""
	].join("\n"),
	"pwapp/route.spec.mjs": [
		"import { expect, test } from \"@playwright/test\";",
		"",
		"test(\"its requests, answered by routes\", async ({ context, page }) => {",
		"\tawait context.route(\"**/{filed,blocked}\", async (route) => route.fulfill({ \"path\": \"pwapp/filed.txt\" }));",
		"\tawait page.route(\"**/api/greeting\", async (route) => route.fulfill({ \"json\": { \"text\": \"hello\" } }));",
		"\tawait page.route(\"https://api.example.invalid/**\", async (route) => route.fulfill({ \"body\": \"sunny\" }));",
		"\tawait page.route(\"**/blocked\", async (route) => route.abort());",
		"\tawait page.getByRole(\"button\").click();",
		"\tawait expect(page.locator(\"output\")).toHaveText(\"{\\\"text\\\":\\\"hello\\\"} | sunny | real | failed | from a file\", { \"timeout\": 30000 });",
		"});",
		""
	].join("\n")
};

test("a spec's routes answer the app's requests: fulfilled, aborted, or on where they were going", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const terminal = await openTerminal(workbench);

	await terminal.input.pressSequentially("cd pwapp && vite\n");

	const app = page.frameLocator("app-window[data-preview-port] iframe");

	await expect(app.locator("button")).toHaveText("ready", { "timeout": 90_000 });
	await openFile(workbench, "pwapp/route.spec.mjs");
	await runCommand(workbench, "Editor: Run File");
	await expect(workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first()).toContainText("pass 1", { "timeout": 120_000 });
	await expect(app.locator("output")).toHaveText("{\"text\":\"hello\"} | sunny | real | failed | from a file");
});
