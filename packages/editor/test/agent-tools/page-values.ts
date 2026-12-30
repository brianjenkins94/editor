// What a page's code saw, in the Margin beside it as the page is used (F-87): no breakpoint, and nothing asked for.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/page-values.ts
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("page-values");
const { ask } = session;

const COUNTER = `import { AFTER_ONCE } from "./later";

const button = document.querySelector("button");
let count = 0;

function said(times: number): string {
	if (times > 1) {
		return \`\${times} times\${AFTER_ONCE}\`;
	}

	return "once";
}

pages: for (const page of ["one", "two"]) {
	for (const letter of page) {
		if (letter === "w") continue pages;
	}
}

button.addEventListener("click", () => {
	count += 1;
	button.textContent = said(count);
});
button.textContent = "ready";
`;

test("a page's values show beside its code, and change as it's used", async () => {
	const workbench = session.workbench();
	const beside = (text: RegExp) => workbench.locator(".pane-item", { "hasText": text }).first();
	const button = session.page.locator("app-window[data-preview-port] iframe").first().contentFrame().locator("button");

	// eslint-disable-next-line webawesome/no-html-in-strings -- the page a program in the test serves
	await ask("files.write", { "path": "counter/index.html", "content": "<!doctype html><title>Counter</title><button>not yet</button><script type=module src=/main.ts></script>" });
	await ask("files.write", { "path": "counter/main.ts", "content": COUNTER });
	await ask("files.write", { "path": "counter/later.ts", "content": "const seen = \"before it opened\";\n\nexport const AFTER_ONCE = seen.slice(0, 0);\n" });
	await session.terminal("cd counter && vite", { "fresh": true });
	await button.getByText("ready").waitFor({ "timeout": 90_000 });
	await session.open("counter/main.ts");

	// as it loaded
	await beside(/button =\s*<button>/u).waitFor({ "timeout": 30_000 });
	await beside(/page =\s*"one"\s*"two"/u).waitFor();

	// as it's used: a click's value, the way the branch went, and what the function gave back
	await button.dispatchEvent("click");
	await beside(/count =\s*1/u).waitFor({ "timeout": 10_000 });
	await beside(/return\s*"once"/u).waitFor();
	await button.dispatchEvent("click");
	await beside(/count =\s*2/u).waitFor({ "timeout": 10_000 });
	await beside(/if\s*then/u).waitFor();
	await beside(/return\s*"2 times"/u).waitFor();

	// (what a file made before it was opened, as it opens)
	await session.open("counter/later.ts");
	await beside(/seen =\s*"before it opened"/u).waitFor({ "timeout": 10_000 });
	await session.open("counter/main.ts");

	// as it's edited: the page's own values still, not those of the module run without its page
	await ask("files.write", { "path": "counter/main.ts", "content": COUNTER.replace("count = 0", "count = 40") });
	await beside(/count =\s*40/u).waitFor({ "timeout": 30_000 });
	await button.dispatchEvent("click");
	await beside(/count =\s*41/u).waitFor({ "timeout": 10_000 });
});
