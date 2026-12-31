// A pane view that's blocks (editor-api's pane.ts), given by an extension of nobody's: what's dragged is its to write, in
// the code, and the blocks are read from that.
import { expect, test } from "@playwright/test";
import { openEditor, openFile } from "./editor";

const TEA = "function makeTea() {\n\tfill();\n\n\tif (hot(\"kettle\")) {\n\t\tsteep();\n\t}\n\n\tdrink();\n}\n";

// Every line that ends in a brace holds those further in than it, and every other says itself.
const EXTENSION = `
const vscode = require("vscode");

function read(uri) {
	const document = vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri);
	const lines = document.getText().split("\\n");
	const open = [];
	const found = [];

	lines.forEach((line, index) => {
		if (line.trim() === "}") {
			open.pop().to = index;
		} else if (line.trim() !== "") {
			const one = { "id": "line-" + index, "in": open.at(-1)?.id, "says": line.trim(), "from": index, "to": index, "holds": line.endsWith("{") };

			found.push(one);

			if (one.holds) {
				open.push(one);
			}
		}
	});

	return { document, lines, found };
}

async function write(document, lines) {
	const edit = new vscode.WorkspaceEdit();

	edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), lines.join("\\n"));
	await vscode.workspace.applyEdit(edit);
}

const wordOf = (says) => /"(\\w+)"/.exec(says)?.[1];

exports.activate = function() {
	vscode.commands.registerCommand("tea.paneView", (uri) => {
		const { found } = read(uri);
		const [all, ...rest] = found;

		return {
			"groups": [{ "id": all.id, "label": "Making tea", "at": { "lines": [all.from, all.to] } }],
			"items": rest.map((one) => {
				const word = wordOf(one.says);

				return {
					"id": one.id,
					"in": one.in,
					"at": { "lines": [one.from, one.to] },
					"content": { "block": {
						"kind": one.holds ? "question" : "action",
						"icon": one.holds ? "search" : "play",
						"sentence": word === undefined
							? [one.says.replace("();", "")]
							: ["if the", { "text": word, "choices": ["kettle", "pan"].map((name) => ({ "title": name, "command": "tea.heat", "arguments": [uri, one.from, name] })) }, "is hot"],
						...one.holds && { "holds": true }
					} }
				};
			}),
			"library": [{ "id": "stir", "icon": "rotate-ccw", "title": "Stir" }, { "id": "say", "title": "Say" }],
			"drop": { "title": "Move", "command": "tea.move", "arguments": [uri] }
		};
	});
	vscode.commands.registerCommand("tea.heat", async (uri, line, name) => {
		const { document, lines } = read(uri);

		await write(document, lines.map((each, index) => index === line ? each.replace(/"\\w+"/, JSON.stringify(name)) : each));
	});
	vscode.commands.registerCommand("tea.move", async (uri, { block, entry, into, index }) => {
		if (entry === "say") {
			throw new Error("There's nothing to say.");
		}

		const { document, lines, found } = read(uri);
		const one = found.find(({ id }) => id === block);
		const holder = found.find(({ id }) => id === into);
		const taken = one === undefined ? ["stir();"] : lines.slice(one.from, one.to + 1);
		const left = lines.map((line, at) => one !== undefined && at >= one.from && at <= one.to ? undefined : line);

		if (holder !== undefined) {
			const before = found.filter((each) => each.in === into)[index]?.from ?? holder.to;
			const depth = /^\\t*/.exec(lines[holder.from])[0] + "\\t";
			const was = /^\\t*/.exec(taken[0])[0];

			left.splice(before, 0, ...taken.map((line) => depth + line.slice(was.length)));
		}

		await write(document, left.filter((line) => line !== undefined));
	});
	vscode.commands.executeCommand("editor.pane.refresh", "tea");
};
`;

async function openTea(page) {
	const base = `/__test-api/extensions/${crypto.randomUUID()}/`;

	await page.route(`**${base}**`, async function(route) {
		const manifest = {
			"name": "tea",
			"publisher": "nobody",
			"version": "0.0.1",
			"engines": { "vscode": "*" },
			"browser": "extension.js",
			"activationEvents": ["onStartupFinished"],
			"contributes": { "paneViews": [{ "id": "tea", "label": "Tea" }] }
		};

		await route.fulfill(route.request().url().endsWith("package.json")
			? { "contentType": "application/json", "body": JSON.stringify(manifest) }
			: { "contentType": "text/javascript", "body": EXTENSION });
	});

	const workbench = await openEditor(page, { "tea.ts": TEA }, { "extension": base });

	await workbench.locator(".monaco-dialog-box").getByRole("button", { "name": "Load", "exact": true }).click();
	await openFile(workbench, "tea.ts");
	await workbench.locator(".notes-margin-tabs").getByText("Tea", { "exact": true }).click({ "timeout": 60_000 });
	await expect(workbench.locator("[data-block]")).toHaveCount(5, { "timeout": 60_000 });

	return workbench;
}

const codeIn = async (workbench) => workbench.locator(".editor-instance .view-line").evaluateAll((lines) => lines.map((line) => ({
	"top": line.getBoundingClientRect().top,
	"text": line.textContent.replaceAll("\u00A0", " ").trim()
})).sort((one, other) => one.top - other.top).map(({ text }) => text).filter((text) => text !== "").join(" "));

const head = (workbench, says: string) => workbench.locator(`[data-block][aria-label="${says}"] > [data-head]`);

async function drag(page, from: ReturnType<typeof head>, to: ReturnType<typeof head>, below: number): Promise<void> {
	const [start, end] = [await from.boundingBox(), await to.boundingBox()];

	await page.mouse.move(start.x + 10, start.y + 8);
	await page.mouse.down();
	await page.mouse.move(start.x + 18, start.y + 16);
	await page.mouse.move(end.x + 30, end.y + end.height * below, { "steps": 4 });
	await page.mouse.up();
}

test("a block dragged, put in from the library or filled changes the code, and each stays level with its own", async ({ page }) => {
	const workbench = await openTea(page);
	const off = async (says: string, code: string) => {
		const block = await head(workbench, says).boundingBox();
		const line = await workbench.locator(".editor-instance .view-line", { "hasText": code }).first().boundingBox();

		return Math.abs(block.y - line.y);
	};

	expect(await off("drink", "drink")).toBeLessThan(3);
	expect(await off("steep", "steep")).toBeLessThan(3);

	const row = await head(workbench, "if the kettle is hot").boundingBox();
	const blank = await workbench.getByRole("button", { "name": "kettle", "exact": true }).boundingBox();

	expect(blank.y).toBeGreaterThanOrEqual(row.y);
	expect(blank.y + blank.height).toBeLessThanOrEqual(row.y + row.height);

	// One line inside the one that holds others, from after it.
	await drag(page, head(workbench, "drink"), head(workbench, "steep"), 1);
	await expect.poll(() => codeIn(workbench)).toBe("function makeTea() { fill(); if (hot(\"kettle\")) { steep(); drink(); } }");
	await expect(workbench.locator("[data-block] [data-block] [data-block]")).toHaveCount(2);
	await expect(workbench.locator("block-stack")).toHaveAttribute("aria-busy", "false");
	expect(await off("drink", "drink")).toBeLessThan(3);

	// What was dropped is where the keyboard is, and goes on from there.
	await expect(workbench.locator("[data-block][aria-label=\"drink\"]")).toBeFocused();
	await page.keyboard.press("Alt+ArrowUp");
	await expect.poll(() => codeIn(workbench)).toBe("function makeTea() { fill(); if (hot(\"kettle\")) { drink(); steep(); } }");
	await expect(workbench.locator("block-stack")).toHaveAttribute("aria-busy", "false");

	await workbench.getByRole("button", { "name": "Add at the end of Making tea" }).click();
	await workbench.getByRole("menuitem", { "name": "Stir" }).click();
	await expect.poll(() => codeIn(workbench)).toBe("function makeTea() { fill(); if (hot(\"kettle\")) { drink(); steep(); } stir(); }");
	await expect(head(workbench, "stir")).toBeVisible();

	await workbench.getByRole("button", { "name": "kettle", "exact": true }).click();
	await workbench.getByRole("menuitem", { "name": "pan" }).click();
	await expect.poll(() => codeIn(workbench)).toContain("hot(\"pan\")");
	await expect(head(workbench, "if the pan is hot")).toBeVisible();

	// One that can't be goes back, and says why.
	await workbench.getByRole("button", { "name": "Add at the end of Making tea" }).click();
	await workbench.getByRole("menuitem", { "name": "Say" }).click();
	await expect(workbench.locator("block-stack").getByRole("alert")).toHaveText("There's nothing to say.");
	await expect(workbench.locator("[data-block]")).toHaveCount(6);
});
