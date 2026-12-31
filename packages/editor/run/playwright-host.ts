import type { Hub } from "@brianjenkins94/hub";
import type { Expecting, Fetched, Outcome, Routed, Size } from "@brianjenkins94/playwright";
import { createRpcClient } from "@brianjenkins94/hub";
import { contextRoutes, expectOf, Page } from "@brianjenkins94/playwright";
import devices from "editor:playwright-devices";
import library from "editor:playwright-expect";

// A counter the instrumenter writes before a statement (almostnode/instrument): always a statement of its own.
const COUNTER = /\b__ev\.s\(\d+\);?/gu;

// (a function goes to the page as its text, and a counted spec's has counters in it that only the spec's module has)
const uncounted = (source: string): string => source.replaceAll(COUNTER, "");

// Playwright's options for a page (a config's `use`, `test.use`'s, a context's).
export interface PageOptions { "colorScheme"?: "light" | "dark" | null; "baseURL"?: string; "viewport"?: Size | null; "actionTimeout"?: number; [option: string]: unknown }

const EMULATED = new Set([
	"actionTimeout",
	"baseURL",
	"colorScheme",
	"viewport"
]);
// (about how it's run or kept, not what the page is)
const ASIDE = new Set([
	"acceptDownloads",
	"browserName",
	"bypassCSP",
	"channel",
	"contextOptions",
	"headless",
	"ignoreHTTPSErrors",
	"launchOptions",
	"navigationTimeout",
	"screen",
	"screenshot",
	"serviceWorkers",
	"trace",
	"video"
]);
const VIEWPORT: Size = { "width": 1280, "height": 720 };

// What `options` ask of a page that a window here isn't, by name: what differs from a desktop Chrome's.
const unmet = (options: PageOptions): string[] => Object.entries(options).filter(([name, value]) => value !== undefined && !EMULATED.has(name) && !ASIDE.has(name) && devices["Desktop Chrome"][name] !== value).map(([name]) => name);

// What playwright-test.ts finds as `__editorPlaywright`: a page per test, each op run in its preview window by the shell
// (`playwright.run`), and `expect`. `released` is told as a test's page is done with, before its window closes. `read` reads a
// file of the program's, by its path from where it runs.
export function editorPlaywright(hub: Hub, released: () => Promise<void>, read: (path: string) => Promise<Uint8Array>) {
	const rpc = createRpcClient(hub);
	const pageIds = new WeakMap<Page, string>();
	const told = new Map<string, () => void>();
	const holding = new Map<string, { "held": Promise<void>; "letGo": () => void }>();
	const playwrightCall = async (id: string, name: string, ...args: unknown[]): Promise<unknown> => {
		await holding.get(id)?.held;

		// (what a page is asked to do can take as long as it does, as Playwright's evaluate has no time of its own)
		return rpc.request("playwright.run", { "page": id, "call": name, "args": args }, {
			"timeoutMs": name === "evaluate"
				? 600_000
				: 60_000,
			"waitForResponderMs": 10_000
		});
	};

	// (a lock of the page's own, held while this worker lives: the browser lets it go when a run is stopped, which can't
	// release its pages, and the shell closes their windows then)
	const hold = (id: string): void => {
		const { promise, "resolve": letGo } = Promise.withResolvers<void>();

		holding.set(id, {
			"held": new Promise((resolve) => {
				void navigator.locks.request(id, async () => {
					resolve();

					return promise;
				});
			}),
			"letGo": letGo
		});
	};

	// (made as a program first asks for it: most never do)
	let made: ReturnType<typeof expectOf> | undefined;
	const playwright = {
		get "expect"() { return (made ??= expectOf(library)).expect; },
		get "mergeExpects"() { return (made ??= expectOf(library)).mergeExpects; },
		"expecting": (given: Expecting) => { (made ??= expectOf(library)).expecting(given); },
		"devices": devices,
		"unmet": unmet,
		"contextRoutes": contextRoutes,
		"page": (options: PageOptions = {}) => {
			const from = (url: string): string => (options.baseURL === undefined
				? url
				: new URL(url, options.baseURL).href);
			const id = crypto.randomUUID();
			// (said by the shell as it changes)
			let address = "about:blank";
			let viewport = options.viewport === undefined
				? VIEWPORT
				: options.viewport;

			told.set(id, hub.subscribe(`playwright.at.${id}`, (data) => {
				address = data as string;
			}));
			hold(id);

			const emulated = playwrightCall(id, "emulate", {
				"colorScheme": options.colorScheme === undefined
					? "light"
					: options.colorScheme,
				"viewport": viewport
			});
			const page = new Page({
				"run": async (op) => playwrightCall(id, "run", op.action === "evaluate" || op.action === "evaluateAll"
					? {
							...op,
							"args": [
								uncounted(String(op.args[0])),
								op.args[1]
							]
						}
					: op) as Promise<Outcome>,
				"goto": async (url) => {
					await emulated;
					await playwrightCall(id, "goto", from(url));
				},
				"reload": async () => {
					await playwrightCall(id, "reload");
				},
				"evaluate": async (source, arg) => playwrightCall(id, "evaluate", uncounted(source), arg),
				"errors": async () => playwrightCall(id, "errors") as Promise<string[]>,
				"close": async () => playwright.release(page, false),
				"baseURL": options.baseURL,
				"url": () => address,
				"viewportSize": () => viewport,
				"setViewportSize": async (size) => {
					await playwrightCall(id, "emulate", { "viewport": size });
					viewport = size;
				},
				"title": async () => playwrightCall(id, "title") as Promise<string>,
				"fetch": async (url, init) => playwrightCall(id, "fetch", from(url), init) as Promise<Fetched>,
				"routes": async (matches) => {
					await playwrightCall(id, "routes", matches);
				},
				"routed": async () => playwrightCall(id, "routed") as Promise<Routed[] | undefined>,
				"answer": async (held, answer) => {
					await playwrightCall(id, "answer", held, answer);
				},
				"read": read
			});

			if (options.actionTimeout !== undefined && options.actionTimeout > 0) {
				page.setDefaultTimeout(options.actionTimeout);
			}

			pageIds.set(page, id);

			return page;
		},
		"release": async (page: Page, kept: boolean) => {
			const id = pageIds.get(page);

			if (id !== undefined) {
				await released();
				await playwrightCall(id, "release", kept);
				holding.get(id)?.letGo();
				holding.delete(id);
				told.get(id)?.();
				told.delete(id);
			}
		}
	};

	return playwright;
}
