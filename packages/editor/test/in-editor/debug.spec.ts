// The debugger (packages/editor/debugger/): F5 runs the open file in Run File's worker, and what it logs shows in the
// Debug Console. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, runCommand } from "./editor";

// The Variables view's Local scope, open: VS Code may expand the first scope itself, and a person clicks it if it hasn't.
async function openLocal(workbench) {
	const local = workbench.locator(".debug-variables").getByRole("treeitem", { "name": "Scope Local" });

	await expect(local).toBeVisible({ "timeout": 30_000 });

	if (await local.getAttribute("aria-expanded") === "false") {
		await local.click();
	}
}

test("F5 runs the open file, and what it logs is the Debug Console's", async ({ page }) => {
	const workbench = await openEditor(page, { "two.ts": "console.log(\"one\");\nconsole.log(\"two\");\n" });

	await openFile(workbench, "two.ts");
	await codeOf(workbench).press("F5");

	const console = workbench.locator(".repl");

	await expect(console).toContainText("one", { "timeout": 30_000 });
	await expect(console).toContainText("two");
});

test("F5 gives the program the variables in its folder's .env, with no launch configuration", async ({ page }) => {
	const workbench = await openEditor(page, {
		".env": "# what the program reads\nGREETING=hello\nQUOTED=\"two words\"\n",
		"env.ts": "console.log(\"greeting \" + process.env.GREETING + \", quoted \" + process.env.QUOTED);\n"
	});

	await openFile(workbench, "env.ts");
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".repl")).toContainText("greeting hello, quoted two words", { "timeout": 30_000 });
});

test("F5 stops at a breakpoint, before its line runs, and goes on when continued", async ({ page }) => {
	const workbench = await openEditor(page, { "two.ts": "console.log(\"one\");\nconsole.log(\"two\");\n" });
	const code = codeOf(workbench);

	await openFile(workbench, "two.ts");
	await code.press("ArrowDown");
	await code.press("F9");
	await code.press("F5");

	const console = workbench.locator(".repl");

	await expect(workbench.locator(".debug-top-stack-frame-line")).toBeVisible({ "timeout": 30_000 });
	await expect(console).toContainText("one");
	await expect(console).not.toContainText("two");

	await code.press("F5");
	await expect(console).toContainText("two", { "timeout": 30_000 });
});

const SHOP = `function total(prices: number[]) {
	let sum = 0;

	for (const price of prices) {
		sum += price;
	}

	return sum;
}

console.log("first");
console.log(total([1, 2]));
console.log("last");
`;

// A breakpoint on a line, as F9 there sets one, or takes it away.
async function toggleBreakpoint(workbench, line) {
	const code = codeOf(workbench);

	await code.press("Control+g");

	const go = workbench.locator(".quick-input-widget input").first();

	await go.fill(`:${line}`);
	await go.press("Enter");
	await expect(workbench.locator(".statusbar-item", { "hasText": `Ln ${line},` })).toBeVisible({ "timeout": 30_000 });
	await code.press("F9");
}

async function stoppedAt(workbench, line) {
	await expect(workbench.locator(".debug-call-stack").getByRole("row", { "name": `line ${line},` }).first()).toBeVisible({ "timeout": 30_000 });
}

test("A breakpoint on a function's opening line stops at its first statement, and one with nothing to stop at isn't shown as set", async ({ page }) => {
	const workbench = await openEditor(page, { "shop.ts": SHOP });

	await openFile(workbench, "shop.ts");
	await toggleBreakpoint(workbench, 1);
	await toggleBreakpoint(workbench, 9);
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 2);
	await expect(workbench.locator(".debug-breakpoints").getByRole("checkbox", { "name": "shop.ts" })).toHaveCount(2);
	await expect(workbench.locator(".debug-breakpoints .codicon-debug-breakpoint-unverified")).toHaveCount(1);
});

test("A breakpoint set or taken away as the program is stopped counts from then on", async ({ page }) => {
	const workbench = await openEditor(page, { "shop.ts": SHOP });

	await openFile(workbench, "shop.ts");
	await toggleBreakpoint(workbench, 11);
	await toggleBreakpoint(workbench, 12);
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 11);
	await toggleBreakpoint(workbench, 12);
	await toggleBreakpoint(workbench, 8);
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 8);
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".repl")).toContainText("last", { "timeout": 30_000 });
});

test("Stopped, the Variables view shows what the program can see there", async ({ page }) => {
	const workbench = await openEditor(page, { "tally.ts": "const limit = 2;\n\nfunction tally(count: number) {\n\tconst doubled = count * limit;\n\n\treturn doubled;\n}\n\nconsole.log(tally(3));\n" });
	const code = codeOf(workbench);

	await openFile(workbench, "tally.ts");

	for (let line = 0; line < 5; line += 1) {
		await code.press("ArrowDown");
	}

	await code.press("F9");
	await code.press("F5");

	const variables = workbench.locator(".debug-variables");

	await openLocal(workbench);

	await expect(variables.getByRole("treeitem", { "name": "doubled, value 6" })).toBeVisible();
	await expect(variables.getByRole("treeitem", { "name": "count, value 3" })).toBeVisible();
});

test("Stopped, Step Into goes into a call, Step Over to the next line and Step Out back to the caller", async ({ page }) => {
	const workbench = await openEditor(page, { "tally.ts": "const limit = 2;\n\nfunction tally(count: number) {\n\tconst doubled = count * limit;\n\n\treturn doubled;\n}\n\nconst total = tally(3);\n\nconsole.log(total);\n" });
	const code = codeOf(workbench);
	const stack = workbench.locator(".debug-call-stack");
	// (the debug toolbar's buttons: a browser keeps F11 for itself, so Step Into's key isn't F11 on every platform)
	const step = (how) => workbench.locator(`.debug-toolbar .codicon-debug-step-${how}`).click();

	await openFile(workbench, "tally.ts");

	for (let line = 0; line < 8; line += 1) {
		await code.press("ArrowDown");
	}

	await code.press("F9");
	await code.press("F5");
	await expect(stack.getByRole("row", { "name": "line 9," })).toBeVisible({ "timeout": 30_000 });

	await step("into");
	await expect(stack.getByRole("row", { "name": "line 4," })).toBeVisible({ "timeout": 30_000 });

	await step("over");
	await expect(stack.getByRole("row", { "name": "line 6," })).toBeVisible({ "timeout": 30_000 });

	await step("out");
	await expect(stack.getByRole("row", { "name": "line 11," })).toBeVisible({ "timeout": 30_000 });
});

test("Stopped, Step Back returns the program to where it last stopped, as it was there", async ({ page }) => {
	const workbench = await openEditor(page, { "tally.ts": "function tally(count: number) {\n\tlet doubled = count;\n\n\tdoubled *= 2;\n\n\treturn doubled;\n}\n\nconsole.log(tally(3));\n" });
	const code = codeOf(workbench);
	const stack = workbench.locator(".debug-call-stack");
	const variables = workbench.locator(".debug-variables");

	await openFile(workbench, "tally.ts");

	for (let line = 0; line < 3; line += 1) {
		await code.press("ArrowDown");
	}

	await code.press("F9");
	await code.press("F5");
	await openLocal(workbench);
	await expect(variables.getByRole("treeitem", { "name": "doubled, value 3" })).toBeVisible();

	await workbench.locator(".debug-toolbar .codicon-debug-step-over").click();
	await expect(stack.getByRole("row", { "name": "line 6," })).toBeVisible({ "timeout": 30_000 });
	await openLocal(workbench);
	await expect(variables.getByRole("treeitem", { "name": "doubled, value 6" })).toBeVisible();

	await workbench.locator(".debug-toolbar .codicon-debug-step-back").click();
	await expect(stack.getByRole("row", { "name": "line 4," })).toBeVisible({ "timeout": 30_000 });
	await openLocal(workbench);
	await expect(variables.getByRole("treeitem", { "name": "doubled, value 3" })).toBeVisible();
});

test("Stopped in a call, choosing its caller in the Call Stack shows what the caller sees", async ({ page }) => {
	const workbench = await openEditor(page, { "scale.ts": "function double(value: number) {\n\treturn value * 2;\n}\n\nfunction scale(factor: number) {\n\tconst scaled = double(factor);\n\n\treturn scaled;\n}\n\nconsole.log(scale(3));\n" });
	const code = codeOf(workbench);
	const variables = workbench.locator(".debug-variables");

	await openFile(workbench, "scale.ts");
	await code.press("ArrowDown");
	await code.press("F9");
	await code.press("F5");
	await openLocal(workbench);
	await expect(variables.getByRole("treeitem", { "name": "value, value 3" })).toBeVisible();

	await workbench.locator(".debug-call-stack").getByRole("row", { "name": "Stack Frame scale," }).click();

	await openLocal(workbench);

	await expect(variables.getByRole("treeitem", { "name": "factor, value 3" })).toBeVisible();
});

test("Pause stops a program that's running where it is", async ({ page }) => {
	const workbench = await openEditor(page, { "spin.ts": "let turns = 0;\n\nconsole.log(\"spinning\");\n\nfor (;;) {\n\tturns += 1;\n}\n" });

	const code = codeOf(workbench);

	await openFile(workbench, "spin.ts");
	await code.press("F5");
	// (once it says it's running, as a person would know: Pause before its first line runs stops there)
	await expect(workbench.locator(".repl")).toContainText("spinning", { "timeout": 30_000 });
	await workbench.locator(".debug-toolbar .codicon-debug-pause").click({ "timeout": 30_000 });
	await expect(workbench.locator(".debug-toolbar .codicon-debug-continue")).toBeVisible({ "timeout": 30_000 });

	// (VS Code opens Run and Debug when a program stops on its own, not when it's paused)
	await runCommand(workbench, "View: Show Run and Debug");
	await expect(workbench.locator(".debug-call-stack").getByRole("row", { "name": "line 6," })).toBeVisible({ "timeout": 30_000 });
	await code.press("Shift+F5");
});

test("Stopped, the Variables view's Event loop lists the timers the run is still to fire", async ({ page }) => {
	const workbench = await openEditor(page, { "waits.ts": "function later() {}\nsetTimeout(later, 60_000);\nconsole.log(\"set\");\n" });
	const code = codeOf(workbench);
	const variables = workbench.locator(".debug-variables");

	await openFile(workbench, "waits.ts");
	await code.press("ArrowDown");
	await code.press("ArrowDown");
	await code.press("F9");
	await code.press("F5");
	await variables.getByRole("treeitem", { "name": "Scope Event loop" }).click({ "timeout": 30_000 });
	await expect(variables.getByRole("treeitem", { "name": "setTimeout 60000ms, value ƒ later" })).toBeVisible({ "timeout": 30_000 });
	await code.press("Shift+F5");
});

test("Skip Waits, on the debug toolbar, fires the run's timers as soon as nothing else is left to do", async ({ page }) => {
	const workbench = await openEditor(page, { "waits.ts": "console.log(\"waiting\");\nsetTimeout(() => console.log(\"waited an hour\"), 3_600_000);\n" });
	const console = workbench.locator(".repl");

	await openFile(workbench, "waits.ts");
	await codeOf(workbench).press("F5");
	await expect(console).toContainText("waiting", { "timeout": 30_000 });
	await workbench.locator(".debug-toolbar .codicon-rocket").click({ "timeout": 30_000 });
	await expect(console).toContainText("waited an hour", { "timeout": 30_000 });
});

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

test("Stopped, the Debug Console evaluates in the program, and what it sets shows in Variables", async ({ page }) => {
	const workbench = await openEditor(page, { "shop.ts": SHOP });

	await openFile(workbench, "shop.ts");
	await toggleBreakpoint(workbench, 8);
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 8);
	await openLocal(workbench);
	await expect(workbench.locator(".debug-variables").getByRole("treeitem", { "name": "sum, value 3" })).toBeVisible();

	const input = workbench.locator(".repl-input-wrapper .native-edit-context, .repl-input-wrapper textarea").first();

	await input.focus();
	await input.pressSequentially("sum = prices.length * 100");
	await input.press("Enter");
	await expect(workbench.locator(".repl .evaluation-result")).toContainText("200", { "timeout": 30_000 });
	await expect(workbench.locator(".debug-variables").getByRole("treeitem", { "name": "sum, value 200" })).toBeVisible({ "timeout": 30_000 });
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".repl")).toContainText("last", { "timeout": 30_000 });
	await expect(workbench.locator(".repl")).toContainText("200");
});

test("With Uncaught Exceptions on, the program stops where it throws what nothing catches, and says what", async ({ page }) => {
	const workbench = await openEditor(page, { "throws.ts": "try {\n\tthrow new Error(\"handled\");\n} catch {}\n\nfunction fail(reason: string) {\n\tthrow new Error(reason);\n}\n\nfail(\"not handled\");\n" });

	await openFile(workbench, "throws.ts");
	await toggleBreakpoint(workbench, 9);
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 9);
	await workbench.locator(".debug-breakpoints .breakpoint.exception", { "hasText": "Uncaught Exceptions" }).locator(".monaco-checkbox").click();
	await codeOf(workbench).press("F5");
	await stoppedAt(workbench, 6);
	await expect(workbench.locator(".exception-widget")).toContainText("not handled", { "timeout": 30_000 });
});
