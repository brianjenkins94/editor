import type { Hub } from "@brianjenkins94/hub";
import type { Fetched, Outcome, Routed } from "@brianjenkins94/playwright";
import { createRpcClient } from "@brianjenkins94/hub";
import { Page, expect as playwrightExpect } from "@brianjenkins94/playwright";

// What playwright-test.js finds as `__editorPlaywright`: a page per test, each op run in its preview window by the shell
// (`playwright.run`), and `expect`. `released` is told as a test's page is done with, before its window closes.
export function editorPlaywright(hub: Hub, released: () => Promise<void>) {
	const rpc = createRpcClient(hub);
	const pageIds = new WeakMap<Page, string>();
	const playwrightCall = async (id: string, name: string, ...args: unknown[]): Promise<unknown> => rpc.request("playwright.run", { "page": id, "call": name, "args": args }, { "timeoutMs": 60_000, "waitForResponderMs": 10_000 });

	const playwright = {
		"page": (options: { "colorScheme"?: "light" | "dark" | null } = {}) => {
			const id = crypto.randomUUID();
			const emulated = options.colorScheme === undefined
				? Promise.resolve()
				: playwrightCall(id, "emulate", { "colorScheme": options.colorScheme });
			const page = new Page({
				"run": async (op) => playwrightCall(id, "run", op) as Promise<Outcome>,
				"goto": async (url) => {
					await emulated;
					await playwrightCall(id, "goto", url);
				},
				"evaluate": async (source, arg) => playwrightCall(id, "evaluate", source, arg),
				"errors": async () => playwrightCall(id, "errors") as Promise<string[]>,
				"close": async () => playwright.release(page, false),
				"url": async () => playwrightCall(id, "url") as Promise<string>,
				"title": async () => playwrightCall(id, "title") as Promise<string>,
				"fetch": async (url, init) => playwrightCall(id, "fetch", url, init) as Promise<Fetched>,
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
			}
		},
		"expect": playwrightExpect
	};

	return playwright;
}
