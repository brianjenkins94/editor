import { expect, test } from "@playwright/test";
import { codeOf, openEditor, openFile, runCommand } from "./editor";

test("The Margin draws a box around each step of a file, which says whether it ran and stays on its code as the file's edited", async ({ page }) => {
	const workbench = await openEditor(page, { "days.ts": "// What it costs a day.\nconst rate = 2;\nconst days = 7;\n\nfunction priced(count: number) {\n\treturn count * rate;\n}\n\nfunction refunded() {\n\treturn -rate;\n}\n\nlet total = 0;\n\nfor (let day = 0; day < days; day += 1) {\n\ttotal += priced(1);\n}\n" });
	const labels = workbench.locator(".notes-margin-group-label");
	const box = (label: string) => workbench.locator(".notes-margin-group", { "hasText": label });
	// (how far the box's top is from the top of its code's first line)
	const off = async (label: string, code: string) => {
		const boxed = await box(label).boundingBox();
		const line = await workbench.locator(".editor-instance .view-line", { "hasText": code }).first().boundingBox();

		return Math.abs(boxed.y - line.y);
	};

	await openFile(workbench, "days.ts");
	await expect(labels).toHaveText(["What it costs a day.", "priced", "refunded", "total", "day"], { "timeout": 60_000 });
	expect(await off("priced", "function priced")).toBeLessThan(3);

	await runCommand(workbench, "Editor: Run File");
	await expect(labels).toHaveText([/^What it costs a day\.\s*ran$/u, /^priced\s*ran$/u, /^refunded\s*(?:didn't run|partly ran)$/u, /^total\s*ran$/u, /^day\s*ran$/u], { "timeout": 60_000 });

	// Halfway through a statement, when the file doesn't parse, each box is still on its code.
	await codeOf(workbench).press("ControlOrMeta+Home");
	await codeOf(workbench).pressSequentially("const = ");
	await codeOf(workbench).press("Enter");
	await codeOf(workbench).press("Enter");
	await expect.poll(async () => off("priced", "function priced"), { "timeout": 30_000 }).toBeLessThan(3);
	await expect(labels).toHaveCount(5);
});

test("A file's boxes are drawn from the top as it's read, and one that can't be read in pieces has them too", async ({ page }) => {
	const workbench = await openEditor(page, {
		"long.ts": "const first = 1;\n\nfunction long() {\n" + Array.from({ "length": 150 }, (_, index) => `\tconsole.log(first + ${String(index)}, "${String(index)}");\n`).join("") + "}\n",
		"quoted.ts": "const quoted = `\nconst inside = 1;\n`;\n\nfunction after() {\n\treturn quoted;\n}\n"
	});
	const labels = workbench.locator(".notes-margin-group-label");

	await openFile(workbench, "long.ts");
	await expect(labels).toHaveText(["first"], { "timeout": 60_000 });
	await expect(labels).toHaveText(["first", "long"], { "timeout": 60_000 });

	await openFile(workbench, "quoted.ts");
	await expect(labels).toHaveText(["quoted", "after"], { "timeout": 60_000 });
});
