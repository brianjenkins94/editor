// A repository's components' pages (D-70), which nothing on its disk is, served by the editor's own vite from a plugin's
// answers (F-54): each finds its packages by its own package.json, shows its values, and starts over as it's edited.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/components-pages.ts
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("components-pages");
const { ask } = session;

const WAIT_LINE = `import ms from "ms";

export function waitLine(minutes: number): HTMLElement {
	const line = document.createElement("p");
	const said = ms(minutes * 60_000, { "long": true });

	line.textContent = said;

	return line;
}
`;

test("a repository's components' pages are served, with their values, and again as one's edited", async () => {
	const write = async (path: string, content: string) => ask("files.write", { "path": path, "content": content });
	const page = session.page.locator("app-window[data-preview-port] iframe").first().contentFrame();
	const component = page.locator("iframe").contentFrame();
	const beside = (text: RegExp) => session.workbench().locator(".pane-item", { "hasText": text }).first();

	await write("package.json", JSON.stringify({
		"type": "module",
		"scripts": { "dev": "util-dev" },
		"devDependencies": { "@awesome.me/webawesome": "^3", "@brianjenkins94/util": "https://brianjenkins94.github.io/lib/util@latest.tgz" }
	}));
	await write("components/wait-line/package.json", JSON.stringify({ "name": "wait-line", "type": "module", "dependencies": { "ms": "2.1.3" } }));
	await write("components/wait-line/custom-elements.json", JSON.stringify({ "modules": [{ "declarations": [{ "tagName": "wait-line", "description": "How long is left." }] }] }));
	await write("components/wait-line/src/wait-line.ts", WAIT_LINE);
	await write("components/wait-line/src/examples.ts", "import { waitLine } from \"./wait-line\";\n\nexport const examples = { \"One\": () => waitLine(1) };\n");
	await session.terminal("npm run dev", { "fresh": true });

	// the page to look through them on, with the component's own in it
	await page.getByRole("heading", { "name": "Components" }).waitFor({ "timeout": 90_000 });
	await component.getByText("1 minute").waitFor({ "timeout": 30_000 });
	await session.open("components/wait-line/src/wait-line.ts");
	await beside(/said =\s*"1 minute"/u).waitFor({ "timeout": 30_000 });

	await write("components/wait-line/src/wait-line.ts", WAIT_LINE.replace("minutes * 60_000", "minutes * 120_000"));
	await component.getByText("2 minutes").waitFor({ "timeout": 30_000 });
});

test("a folder's own page is served, with what lib's util asks of Node and what's beside the folder", async () => {
	const write = async (path: string, content: string) => ask("files.write", { "path": path, "content": content });

	await write("game/package.json", JSON.stringify({
		"type": "module",
		"scripts": { "dev": "util-dev" },
		"dependencies": { "@brianjenkins94/util": "https://brianjenkins94.github.io/lib/util@latest.tgz" }
	}));
	await write("game/index.html", "<!doctype html><html><body><p id=\"where\"></p><script type=\"module\" src=\"./index.ts\"></script></body></html>\n");
	await write("game/index.ts", "import { where } from \"../shared/where\";\n\ndocument.querySelector(\"#where\").textContent = where;\n");
	await write("shared/where.ts", "import { isBrowser } from \"@brianjenkins94/util/env\";\n\nexport const where = isBrowser ? \"in a browser\" : \"elsewhere\";\n");
	await session.terminal("cd /workspace/game && npm run dev", { "fresh": true });
	await session.page.locator("app-window[data-preview-port] iframe").last().contentFrame().getByText("in a browser").waitFor({ "timeout": 60_000 });
});
