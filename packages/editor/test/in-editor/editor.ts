/**
 * What a test running in the editor uses to open one: an instance of its own, in a preview window (shared/instance.ts),
 * holding only the files it's given, and the way a person gets around it.
 */
import { expect } from "@playwright/test";

/** The page's address for an editor `instance` that starts with `files`, which the page is given as it asks for them. */
export async function startingWith(page, instance: string, files) {
	const seed = `/__test-files/${instance}.json`;

	await page.route(`**${seed}`, async (route) => route.fulfill({ "json": files }));

	return `instance=${instance}&seed=${seed}`;
}

/** An editor of its own, holding `files` (each path from its workspace's root, with its text): its workbench, once it's up. `extension`: one from outside the editor, by its address. `hash`: the address's. `at`: where it's served, if not where this one is. */
export async function openEditor(page, files, { extension, api, at = "", hash = "" }: { "extension"?: string; "api"?: string; "at"?: string; "hash"?: string } = {}) {
	const starting = await startingWith(page, `test-${crypto.randomUUID()}`, files);

	// (`api`: its API's address, the test's own — api-stand-in.ts — for one on localhost)
	await page.goto(`${at}?${starting}${extension === undefined
		? ""
		: `&extension=${encodeURIComponent(extension)}`}${api === undefined
		? ""
		: `&api=${encodeURIComponent(api)}`}${hash}`);

	const workbench = page.frameLocator("iframe[title='editor']").frameLocator("iframe");

	await expect(workbench.getByRole("treeitem").first()).toBeVisible({ "timeout": 120_000 });

	return workbench;
}

/** A command, from the palette, as a person runs one. The palette closes when its window loses focus, as it does to another
 *  spec's editor in the same page (test/in-editor.ts runs two at once), and an Enter then runs nothing: so it's opened
 *  again until Enter goes to it. So it is when the command isn't listed: an extension's commands are registered a moment
 *  after the editor shows its files, and a palette opened before then doesn't list them, even once they are. */
export async function runCommand(workbench, title) {
	const input = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();
	const row = workbench.locator(".quick-input-list .monaco-list-row.focused", { "hasText": title }).first();
	const listed = workbench.locator(".quick-input-list .monaco-list-row", { "hasText": title }).first();

	for (let tries = 1; tries <= 3; tries += 1) {
		await workbench.locator(".monaco-workbench").first().press("F1");
		await input.fill(`>${title}`);

		// (another can come before it, one whose title has this one's in it: down to it, as a person goes)
		const ready = await expect(listed).toBeVisible({ "timeout": 5000 }).then(async () => {
			for (let down = 0; down < 5 && await row.count() === 0; down += 1) {
				await input.press("ArrowDown");
			}
		}).then(async () => expect(row).toBeVisible({ "timeout": 1000 })).then(async () => expect(input).toBeFocused({ "timeout": 1000 })).then(() => true, (error) => {
			if (tries === 3) {
				throw error;
			}

			return false;
		});

		if (ready) {
			await input.press("Enter");

			return;
		}

		await input.press("Escape");
	}
}

/** A file from the Explorer, by its path: each folder opened on the way, as a person goes. */
export async function openFile(workbench, path) {
	const parts = path.split("/");

	for (const [at, name] of parts.entries()) {
		// (at its depth: a name can be at more than one — a commit opened beside the work has the workspace's)
		const row = workbench.locator(`[role='treeitem'][aria-level='${String(at + 1)}'][aria-label='${name}']`);

		await expect(row).toBeVisible({ "timeout": 30_000 });

		if (at === parts.length - 1) {
			// (twice, to keep it: a click's tab is a preview, which the next file opened takes the place of)
			await row.dblclick();
		} else if (await row.getAttribute("aria-expanded") === "false") {
			await row.click();
		}
	}

	await expect(workbench.locator(".tab.active", {
		"hasText": parts.at(-1)
	})).toBeVisible({ "timeout": 30_000 });
}

/** The Problems panel, opened: its rows, each file's and each problem's. */
export async function problems(workbench) {
	await runCommand(workbench, "View: Focus Problems");
	await expect(workbench.locator(".markers-panel")).toBeVisible({ "timeout": 30_000 });

	return workbench.locator(".markers-panel .monaco-list-row");
}

/** Where a person's typing goes in the open file. */
export const codeOf = (workbench) => workbench.locator(".editor-instance .native-edit-context").first();

/** What a workspace is seeded with for a test to read its terminal: drawn as DOM rows, as this setting has it, not on a canvas. */
export const READABLE_TERMINAL = { ".vscode/settings.json": "{ \"terminal.integrated.gpuAcceleration\": \"off\" }\n" };

/** A new terminal, at its prompt: where its keys go, and what it shows (READABLE_TERMINAL). Asked for again if none has come
 *  in 15 s: twice on CI (1b36c848, 4e9ae421) none came in preview-profile.spec, beside preview-devtools.spec opening one of
 *  its own at the same time, in the same page, which can take the focus from the palette between `runCommand`'s look and
 *  its Enter. (Not by its keys, Ctrl+Shift+`: with a file open, in preview-session.spec, that brought none.) */
export async function openTerminal(workbench) {
	const rows = workbench.locator(".xterm-rows");
	const before = await rows.count();

	await runCommand(workbench, "Terminal: Create New Terminal");

	// More, not one more: a panel shown with none in it may come with one of its own.
	const came = await expect(rows.nth(before)).toBeAttached({ "timeout": 15_000 }).then(() => true, () => false);

	if (!came) {
		await runCommand(workbench, "Terminal: Create New Terminal");
	}

	const output = rows.last();

	await expect(output).toContainText("/workspace $", { "timeout": 30_000 });

	return {
		"input": workbench.locator(".xterm-helper-textarea").last(),
		"output": output
	};
}

/** Until `read` (a locator's top, say) is past `than`: what's drawn beside the code moves once BABLR has read the edit, in its own time. */
export async function moved(page, read, than, timeout = 30_000) {
	const until = Date.now() + timeout;

	while (await read() <= than) {
		if (Date.now() > until) {
			throw new Error(`it stayed at ${String(than)}`);
		}

		await page.waitForTimeout(200);
	}
}

/** The open file's text replaced, as a person does it, and saved. */
export async function retype(workbench, text) {
	await codeOf(workbench).press("ControlOrMeta+a");
	await codeOf(workbench).pressSequentially(text);
	await codeOf(workbench).press("ControlOrMeta+s");

	// (one that stayed unsaved says which, and what the editor said of it)
	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 30_000 }).catch(async (error: Error) => {
		throw new Error(`${error.message.slice(0, 160)}; unsaved ${JSON.stringify(await workbench.locator(".tab.dirty").allTextContents())}, told ${JSON.stringify(await workbench.locator(".notification-list-item, .monaco-dialog-box").allTextContents())}, code ${JSON.stringify(await workbench.locator(".view-lines").allTextContents())}`, { "cause": error });
	});
}

/** A package of this workspace's, served by its `npm run dev` in the editor running the spec (run/serve-folder.ts), not one
 *  of its own: its address, and `stop`. What its page runs is the workspace's code, so a test's run reaches it. */
export const serveFolder = async (folder) => globalThis.__editorServe(folder);

/** A page of a dev server: it puts `said` in `#app`, in TypeScript, so running at all says it was compiled. */
export function devApp(folder, said) {
	return {
		...READABLE_TERMINAL,
		[`${folder}/index.html`]: "<!doctype html><html><body><div id=\"app\"></div><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n",
		[`${folder}/src/main.ts`]: `const said: string = ${JSON.stringify(said)};\n\ndocument.querySelector("#app")!.textContent = said;\n`
	};
}

/** What a dev server's window is: as many as are open. */
export const previewWindows = (page) => page.locator("app-window[data-preview-port]");

// Each one's bar, where its controls are.
export const previewBars = (page) => page.locator("[role='dialog'][aria-label^='Preview']");

/** The changes panel (shell/git-panel.tsx), shown: what's changed since the last commit, a row a file. */
export async function changesPanel(page) {
	if (!await page.locator("titled-pane[heading='Changes']").isVisible()) {
		await page.locator("icon-button[label='Toggle changes panel']").click();
	}

	const panel = page.locator("titled-pane[heading='Changes']");

	// (a checkbox clicked where a person does, its box; whether it's checked, its input's)
	return {
		"row": (name) => page.locator("file-row", { "hasText": name }),
		"message": panel.locator("textarea"),
		"commit": panel.locator("inline-form wa-button"),
		"push": panel.locator("[slot='footer'] > wa-button"),
		"outcome": panel.locator("[slot='footer'] > status-line"),
		"all": page.locator("wa-checkbox[aria-label='Select all changes']"),
		"allChecked": page.locator("wa-checkbox[aria-label='Select all changes'] input")
	};
}

// A policy that lets a program write under `folder`, so its run doesn't stop to ask (D-16).
export function writesAllowed(folder: string): string {
	return JSON.stringify({
		"version": 1,
		"rules": [
			{
				"when": {
					"logicalType_id": "all",
					"predicates": [
						{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" },
						{ "target_id": "resource", "operator_id": "starts_with", "argument": folder }
					]
				},
				"then": [
					{ "action_id": "allow" }
				]
			}
		]
	});
}
