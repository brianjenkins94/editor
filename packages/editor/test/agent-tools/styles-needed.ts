// Which of a stylesheet's declarations its page looks the same without (F-231): tried on the page in a preview window, in
// the browser's own pictures of the tab, and offered in the Margin.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/styles-needed.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

// (as a person who shares the tab when asked, in the full build: the headless shell takes no pictures of a tab)
const session = sharedSession("styles-needed", { "chromium": { "channel": "chromium", "args": ["--auto-accept-this-tab-capture"] } });
const { ask } = session;

// eslint-disable-next-line webawesome/no-css-in-strings -- the stylesheet of a page in the test
const CSS = `body {
	margin: 0;
	font-size: 16px;
}

.card {
	min-width: 0;
	padding: 20px;
	border-radius: 4px;
	background: rgb(200, 0, 0);
	cursor: pointer;
}

.card:hover { background: blue }

@media (width < 100px) {
	.card { padding: 0 }
}

p {
	z-index: 1;
}
`;

const SERVER = `import * as fs from "node:fs";
import { createServer } from "node:http";

createServer((request, response) => {
	const css = request.url === "/styles/page.css";

	response.writeHead(200, { "content-type": css ? "text/css" : "text/html" });
	response.end(fs.readFileSync(css ? "looks/styles/page.css" : "looks/index.html"));
}).listen(4335, () => console.log("listening"));
`;

test("what the page looks the same without is offered, and what it doesn't show isn't", async () => {
	const workbench = session.workbench();
	const count = workbench.locator(".pane-item", { "hasText": "The preview looks the same without 3 styles" });
	const offered = (text: string) => workbench.locator(".pane-item", { "hasText": `The preview looks the same without ${text}.` });

	await ask("files.write", { "path": "looks/styles/page.css", "content": CSS });
	// eslint-disable-next-line webawesome/no-html-in-strings -- the page a program in the test serves
	await ask("files.write", { "path": "looks/index.html", "content": "<!doctype html><title>Card</title><link rel=stylesheet href=/styles/page.css><div class=card><p>Hello</p></div>" });
	await ask("files.write", { "path": "looks/serve.mjs", "content": SERVER });
	void ask("run.file", { "path": "looks/serve.mjs" }).catch(() => undefined);
	await session.eventually("the server", async () => ((await ask("runs.list")).some((run) => run.port === 4335)
		? true
		: undefined), 60_000);
	await ask("preview.open", { "port": 4335 });
	await session.open("looks/styles/page.css");
	await session.command("Preview: What This Stylesheet Could Do Without");
	await workbench.getByText("the preview shows 4 of its 10 styles, looks the same without 3, and doesn't show 3.").first().waitFor({ "timeout": 60_000 });

	// (its window is over the Margin)
	await session.page.locator("app-window[label='Preview :4335'] wa-button[aria-label=Close], app-window[label='Preview :4335'] icon-button[label=Close]").first().click();
	await count.getByText("Show").click();
	await offered("min-width: 0").waitFor();

	// a rule with nothing left in it goes whole
	await offered("z-index: 1").hover();
	await offered("z-index: 1").getByText("Take out").click();
	await session.workbench().locator(".editor-instance .view-lines", { "hasText": "z-index" }).waitFor({ "state": "detached" });
	assert.equal(await workbench.locator(".pane-item").count(), 0);
});
