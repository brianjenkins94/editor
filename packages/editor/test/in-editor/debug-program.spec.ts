// What a program run with F5 has of Node's (F-45): its own channels, a data: URL's module and all of console. Runs in the
// editor: Run File.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile } from "./editor";

test("A run's BroadcastChannel reaches the run's own channels, not the editor's, as Node's reaches only its process's", async ({ page }) => {
	const workbench = await openEditor(page, {
		"channel.ts": [
			"const asking = new BroadcastChannel(\"editor.coverage\");",
			"const answering = new BroadcastChannel(\"editor.coverage\");",
			"const heard: string[] = [];",
			"answering.onmessage = function({ data }) {",
			"\tanswering.postMessage({ \"answer\": data.nonce, \"realm\": \"own\" });",
			"};",
			"asking.onmessage = function({ data }) {",
			"\theard.push(data.realm);",
			"};",
			"asking.postMessage({ \"ask\": \"realms\", \"nonce\": \"asked\" });",
			"setTimeout(function() {",
			"\tconsole.log(\"heard \" + heard.join(\",\") + \" from \" + asking.name);",
			"\tasking.close();",
			"\tanswering.close();",
			"}, 1000);",
			""
		].join("\n")
	});

	await openFile(workbench, "channel.ts");
	await codeOf(workbench).press("F5");

	await expect(workbench.locator(".repl")).toContainText("heard own from editor.coverage", { "timeout": 30_000 });
});

test("A program imports a data: URL as a module of its own text, as Node does", async ({ page }) => {
	const workbench = await openEditor(page, {
		"data.ts": [
			"const { said } = await import(\"data:text/javascript,\" + encodeURIComponent(\"function twice(count) { const doubled = count * 2; return doubled; } export const said = 'from data ' + twice(2);\"));",
			"console.log(said);",
			""
		].join("\n")
	});

	await openFile(workbench, "data.ts");
	await codeOf(workbench).press("F5");

	await expect(workbench.locator(".repl")).toContainText("from data 4", { "timeout": 30_000 });
});

test("A program's console has each of Node's methods, as a package binds them all as it loads", async ({ page }) => {
	const workbench = await openEditor(page, {
		"console.ts": "console.log(Object.keys(console).filter((name) => typeof console[name] === \"function\").sort().join(\" \"));\n"
	});

	await openFile(workbench, "console.ts");
	await codeOf(workbench).press("F5");

	await expect(workbench.locator(".repl")).toContainText("Console assert clear context count countReset createTask debug dir dirxml error group groupCollapsed groupEnd info log profile profileEnd table time timeEnd timeLog timeStamp trace warn", { "timeout": 30_000 });
});
