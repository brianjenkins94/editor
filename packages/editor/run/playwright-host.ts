import type { Hub } from "@brianjenkins94/hub";
import type { Fetched, Outcome, Routed } from "@brianjenkins94/playwright";
import { createRpcClient } from "@brianjenkins94/hub";
import { Page, expect as playwrightExpect } from "@brianjenkins94/playwright";

// A counter the instrumenter writes before a statement (almostnode/instrument): always a statement of its own.
const COUNTER = /\b__ev\.s\(\d+\);?/gu;

// (a function goes to the page as its text, and a counted spec's has counters in it that only the spec's module has)
const uncounted = (source: string): string => source.replaceAll(COUNTER, "");

// What playwright-test.ts finds as `__editorPlaywright`: a page per test, each op run in its preview window by the shell
// (`playwright.run`), and `expect`. `released` is told as a test's page is done with, before its window closes.
export function editorPlaywright(hub: Hub, released: () => Promise<void>) {
	const rpc = createRpcClient(hub);
	const pageIds = new WeakMap<Page, string>();
	const holding = new Map<string, { "held": Promise<void>; "letGo": () => void }>();
	const playwrightCall = async (id: string, name: string, ...args: unknown[]): Promise<unknown> => {
		await holding.get(id)?.held;

		// (what a page is asked to do can take as long as it does, as Playwright's evaluate has no time of its own)
		return rpc.request("playwright.run", { "page": id, "call": name, "args": args }, { "timeoutMs": name === "evaluate" ? 600_000 : 60_000, "waitForResponderMs": 10_000 });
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

	const playwright = {
		"page": (options: { "colorScheme"?: "light" | "dark" | null; "baseURL"?: string } = {}) => {
			const from = (url: string): string => (options.baseURL === undefined
				? url
				: new URL(url, options.baseURL).href);
			const id = crypto.randomUUID();

			hold(id);

			const emulated = options.colorScheme === undefined
				? Promise.resolve()
				: playwrightCall(id, "emulate", { "colorScheme": options.colorScheme });
			const page = new Page({
				"run": async (op) => playwrightCall(id, "run", op.action === "evaluate"
					? { ...op, "args": [uncounted(String(op.args[0])), op.args[1]] }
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
				"url": async () => playwrightCall(id, "url") as Promise<string>,
				"title": async () => playwrightCall(id, "title") as Promise<string>,
				"fetch": async (url, init) => playwrightCall(id, "fetch", from(url), init) as Promise<Fetched>,
				"routes": async (matches) => {
					await playwrightCall(id, "routes", matches);
				},
				"routed": async () => playwrightCall(id, "routed") as Promise<Routed[] | undefined>,
				"answer": async (held, answer) => {
					await playwrightCall(id, "answer", held, answer);
				}
			});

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
			}
		},
		"expect": playwrightExpect
	};

	return playwright;
}
