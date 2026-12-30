/**
 * A driver for a page whose window is in reach — the same realm, or same-origin, as a preview's frame is to the shell:
 * each op runs on its document at once (engine.ts `run`), and a request is its window's fetch (request.ts).
 */
import type { Driver } from "./locator";
import { run, usePageScript } from "./engine";
import { fetched, requestInit } from "./request";

/** How long a navigation has to load: under what asks for it over the hub (editor-api's `playwright`), so it's this says why. */
const GOTO_TIMEOUT_MS = 50_000;

/** The page in `window` (a getter, when the frame's window changes as it navigates), driven with Playwright's page script
 *  (page-script.ts's, which the editor's build hands over). */
export function windowDriver(window: Window | (() => Window), script: string): Driver {
	usePageScript(script);

	const current = (): Window => (typeof window === "function" ? window() : window);
	// Its document changing from `before`, and that one loaded. (Not `load`: a navigation replaces the window a listener is
	// on, so one on it never hears.)
	const loaded = async (before: Document, what: string): Promise<void> => {
		const deadline = Date.now() + GOTO_TIMEOUT_MS;

		while (current().document === before || current().document.readyState !== "complete") {
			if (Date.now() > deadline) {
				throw new Error(`${what} hadn't loaded after ${String(GOTO_TIMEOUT_MS)} ms`);
			}

			await new Promise((resolve) => {
				setTimeout(resolve, 50);
			});
		}
	};

	return {
		// (what a function run on an element promises is what it's answered with)
		"run": async (op) => {
			const outcome = run(current().document, op);

			return "value" in outcome ? { ...outcome, "value": await outcome.value } : outcome;
		},
		"goto": async (url) => {
			const target = current();
			const before = target.document;
			// (a blank page's address is no base: its frame's parent's is)
			const from = new URL(target.location.href === "about:blank" ? target.parent.location.href : target.location.href);
			const to = new URL(url, from);

			from.hash = to.hash;

			const sameDocument = from.href === to.href && new URL(url, target.location.href).hash !== "";

			target.location.href = to.href;

			if (sameDocument) {
				return;
			}

			await loaded(before, `page.goto: ${to.href}`);
		},
		"reload": async () => {
			const before = current().document;

			current().location.reload();
			await loaded(before, "page.reload: it");
		},
		"url": async () => current().location.href,
		"title": async () => current().document.title,
		// (from its window: its origin's, its service worker answering)
		"fetch": async (url, init) => fetched(await current().fetch(url, requestInit(init))),
		// (in the page's own realm: its globals, its DOM; what it returns crosses as a structured clone)
		"evaluate": async (source, arg) => (current() as Window & { "eval": (code: string) => (value: unknown) => unknown }).eval(`(${source})`)(arg),
		// (the dev server's recorder, first in its pages' heads: almostnode's vite-dev-server.ts)
		"errors": async () => {
			const page = current() as Window & { "__pageErrors"?: string[] };

			return page.__pageErrors?.splice(0) ?? [];
		}
	};
}
