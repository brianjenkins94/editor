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
// (how long a click that sends the page elsewhere waits for it to go: a download, or an answer of no content, never does)
const LEAVE_TIMEOUT_MS = 5000;

// (a turn of the page's own events: a form is sent after its button's click is over)
const turn = async (): Promise<void> => new Promise((resolve) => {
	const { port1, port2 } = new MessageChannel();

	port1.onmessage = () => {
		port1.close();
		resolve();
	};
	port2.postMessage(undefined);
});

/** What's used of a window's Navigation. */
interface Leaving extends Event { "destination": { "url": string; "sameDocument": boolean }; "downloadRequest": string | null }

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

	// What `act` came to, once the page it sends its window to is there, as Playwright's click on a link waits for it.
	const arriving = async <T extends object>(act: () => T): Promise<T> => {
		const { document, navigation } = current() as Window & { "navigation"?: EventTarget };
		const going = new Set<string>();
		const listening = new AbortController();

		navigation?.addEventListener("navigate", (event) => {
			const { destination, downloadRequest } = event as Leaving;

			if (!destination.sameDocument && downloadRequest === null && /^https?:/u.test(destination.url)) {
				going.add(destination.url);
			}
		}, { "signal": listening.signal });

		// (a router of the page's takes one over as its own, and it's done, or it fails)
		for (const event of ["currententrychange", "navigateerror"]) {
			navigation?.addEventListener(event, () => {
				going.clear();
			}, { "signal": listening.signal });
		}

		try {
			const outcome = act();

			if ("done" in outcome && outcome.done === true) {
				await turn();
			}

			for (const until = Date.now() + LEAVE_TIMEOUT_MS; going.size > 0 && current().document === document && Date.now() < until;) {
				await new Promise((resolve) => {
					setTimeout(resolve, 10);
				});
			}

			return outcome;
		} finally {
			listening.abort();
		}
	};

	return {
		// (what a function run on an element promises is what it's answered with; the keyboard and the mouse wait for no page,
		// as Playwright's)
		"run": async (op) => {
			const outcome = op.steps.length === 0 ? run(current().document, op) : await arriving(() => run(current().document, op));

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
		"url": () => current().location.href,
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
