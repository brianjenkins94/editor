// `playwright` and `playwright-core`, as a program run in the editor has them: `chromium.launch()` gives a browser whose
// pages are preview windows, as a spec's `page` is (F-25, D-28). The pages are packages/playwright's, handed
// over by the run's worker (`__editorPlaywright`), each op run on its window's page in the shell. Not here: other
// browsers, and launching a browser of the program's own.

// (the run's worker's, absent elsewhere: `page()` makes a page, `release(page)` is done with it)
const host = globalThis.__editorPlaywright;

// A context: the pages it made, closed with it.
function contextOf(browser, options) {
	const pages = [];
	const { join, ...routing } = host.contextRoutes();
	const unmet = host.unmet?.(options) ?? [];

	if (unmet.length > 0) {
		console.warn(`Not here, so a context's pages are as they would be without: ${unmet.join(", ")}.`);
	}

	const context = {
		...routing,
		"browser": () => browser,
		"pages": () => [...pages],
		"newPage": async function() {
			const page = host.page(options);

			// (a window of its own, as a launched browser's page starts blank, not the preview that's open)
			await page.goto("about:blank");
			pages.push(page);
			await join(page);

			return page;
		},
		"close": async function() {
			await Promise.all(pages.splice(0).map((page) => host.release(page, false)));
			browser.contexts().splice(browser.contexts().indexOf(context), 1);
		}
	};

	return context;
}

const chromium = {
	"name": () => "chromium",
	"launch": async () => launched(),
	"executablePath": () => ""
};

function launched() {
	if (host === undefined) {
		throw new Error("Unable to launch a browser: a program in the editor has its preview windows, and this one has none.");
	}

	const contexts = [];
	let connected = true;
	const browser = {
		"contexts": () => contexts,
		"isConnected": () => connected,
		"version": () => "editor",
		"browserType": () => chromium,
		"newContext": async function(options = {}) {
			const context = contextOf(browser, options);

			contexts.push(context);

			return context;
		},
		"newPage": async function(options = {}) {
			const context = await browser.newContext(options);

			return context.newPage();
		},
		"close": async function() {
			await Promise.all([...contexts].map((context) => context.close()));
			connected = false;
		}
	};

	return browser;
}

export const devices = host?.devices ?? {};

export default { "chromium": chromium, "devices": devices };
export { chromium };
