import type { Locator, Page } from "playwright";
import * as url from "node:url";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";
import { serve } from "@brianjenkins94/util/vite/dev";

// What an element has fired since, each event's detail: for what an example's page doesn't say itself.
export async function hear(element: Locator, name: string): Promise<() => Promise<unknown[]>> {
	const heard = await element.evaluateHandle(function(target, event) {
		const details: unknown[] = [];

		target.addEventListener(event, function(fired) {
			details.push((fired as CustomEvent).detail);
		});

		return details;
	}, name);

	return () => heard.jsonValue();
}

// A component's own page, or with no name the one they're all looked through on, for its test to use as a person does,
// `prepare` first, before it's opened. It's what util-dev serves, and fails on any error the page throws, or on anything deprecated it uses.
// `example` finds one of its examples by name.
export async function withPage(name: string, use: (page: Page, example: (name: string) => Locator) => Promise<void>, prepare?: (page: Page) => Promise<void>): Promise<void> {
	const server = await serve(url.fileURLToPath(new URL("../..", import.meta.url)), 0, { "watch": false });

	try {
		const browser = await launchChromium();

		try {
			const page = await browser.newPage();
			const errors: Error[] = [];

			page.on("pageerror", (error) => { errors.push(error); });
			page.on("console", function(message) {
				// (Web Awesome's, of what its next major version takes away)
				if (message.type() === "warning" && message.text().includes("is deprecated")) {
					errors.push(new Error(message.text()));
				}
			});
			await prepare?.(page);
			await page.goto(new URL(["components", name, "index.html"].filter((part) => part !== "").join("/"), server.url).href);
			await use(page, (shown) => page.getByRole("region", { "name": shown, "exact": true }));

			if (errors.length > 0) {
				throw new AggregateError(errors, `${name}'s page threw: ${errors.map(({ message }) => message).join("; ")}`);
			}
		} finally {
			await browser.close();
		}
	} finally {
		await server.close();
	}
}
