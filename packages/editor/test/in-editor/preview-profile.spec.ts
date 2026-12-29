/**
 * Preview CPU profiles (shell/preview-profile.ts, workbench/profile-times/index.ts, extensions/insights/times.ts), as a person has
 * them: the Profile button in a preview window's title bar samples its page, and each of the app's functions says on the
 * code where the time went, kept with the run: its share and its time at the end of its line, and on hover its time with
 * what it called and who called it. Runs in the editor: test/in-editor.ts.
 */
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, openTerminal, previewBars, previewWindows, READABLE_TERMINAL, runCommand } from "./editor";

/** An app that spends its time in `spin`, written on line 2 (its served module has a prelude and its types gone). */
const BUSY = `const hold: number = 25;
export function spin(ms: number): number {
	const until = performance.now() + ms;
	let count = 0;

	while (performance.now() < until) {
		count += Math.sqrt(count + 1);
	}

	return count;
}

document.querySelector("#app")!.textContent = "busy";
setInterval(() => {
	spin(hold);
}, 40);
`;

const FILES = {
	...READABLE_TERMINAL,
	"profapp/index.html": "<!doctype html><html><body><div id=\"app\"></div><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n",
	"profapp/src/main.ts": BUSY
};

/** The hover on spin's line, once it says where the time went. */
async function timeOfSpin(workbench) {
	await openFile(workbench, "profapp/src/main.ts");
	await codeOf(workbench).press("Control+g");

	const go = workbench.locator(".quick-input-widget input").first();

	await go.fill(":2:17");
	await go.press("Enter");
	await expect(workbench.locator(".statusbar-item", { "hasText": "Ln 2," })).toBeVisible({ "timeout": 30_000 });

	const hover = workbench.locator(".monaco-hover:not(.hidden)", { "hasText": "of the time profiled" });

	for (let tries = 0; ; tries += 1) {
		await runCommand(workbench, "Show or Focus Hover");

		try {
			await expect(hover.first()).toBeVisible({ "timeout": 5000 });
			break;
		} catch (error) {
			if (tries === 12) {
				const shownHover = await workbench.locator(".monaco-hover:not(.hidden)").allTextContents();

				throw new Error(`the hover didn't say spin's time; it said: ${JSON.stringify(shownHover)}`, { "cause": error });
			}

			await codeOf(workbench).press("Escape");
		}
	}

	return hover;
}

test("a preview's run keeps where its page's time went, with no one asking, in any browser", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, "output": printed } = await openTerminal(workbench);

	await input.pressSequentially("cd profapp && vite\n");

	const shown = previewWindows(page);

	await expect(shown.frameLocator("iframe[title^='Preview']").locator("#app")).toHaveText("busy", { "timeout": 90_000 });
	// (its time is spin's: 25 ms of every 40)
	await new Promise((resolve) => {
		setTimeout(resolve, 3000);
	});
	await input.press("Control+c");
	await expect(shown).toHaveCount(0, { "timeout": 30_000 });

	const hover = await timeOfSpin(workbench);

	await expect(hover.first()).toContainText(/(?:[89]\d|100)% of the time profiled/u);
	await expect(hover.first()).not.toContainText("Called by");

	// And as its program's reading, for a commit to share as statistics: ms of each second it was busy.
	await input.pressSequentially("grep -rho 'spin.*' ../.silo/local/times\n");
	await expect(printed).toContainText(/spin","readings":\[(?:[89]\d\d|1000)/u, { "timeout": 30_000 });
});

test("a preview window's Profile button keeps where its page's time went with the run, on each function's line", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd profapp && vite\n");

	const shown = previewWindows(page);

	await expect(shown.frameLocator("iframe[title^='Preview']").locator("#app")).toHaveText("busy", { "timeout": 90_000 });

	// (a browser without the profiler, as Brave is, has the button say so, and there's nothing more to profile)
	if (!await page.evaluate(() => "Profiler" in window)) {
		await expect(previewBars(page).locator("icon-button[label^='This browser can\\'t profile a page']")).toHaveAttribute("disabled");

		return;
	}

	await previewBars(page).locator("icon-button[label^='Profile its page']").click();

	// While it samples, the button says so.
	await expect(previewBars(page).locator("icon-button[label^='Profiling its page']")).toBeVisible();
	await expect(previewBars(page).locator("icon-button[label^='Profile its page']")).toBeVisible({ "timeout": 60_000 });

	// What it profiled is kept with the dev server's run, when the server stops.
	await input.press("Control+c");
	await expect(shown).toHaveCount(0, { "timeout": 30_000 });

	// Then on the code: the hover on spin's line says its share of the time, and who called it.
	const hover = await timeOfSpin(workbench);

	await expect(hover.first()).toContainText(/\d+% of the time profiled/u);
	await expect(hover.first()).toContainText("Called by");
});
