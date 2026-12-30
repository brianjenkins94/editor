import type { Plugin } from "vite";
import { pageScript } from "@brianjenkins94/playwright/page-script";

const PAGE_SCRIPT = "editor:playwright-page-script";

// What the shell drives a preview's page with: Playwright's own page script, from the installed playwright-core.
export function playwrightPlugin(): Plugin {
	const resolved = "\0" + PAGE_SCRIPT;

	return {
		"name": "editor-playwright-page-script",
		"resolveId": (id) => (id === PAGE_SCRIPT ? resolved : undefined),
		"load": (id) => (id === resolved ? `export default ${JSON.stringify(pageScript())};` : undefined)
	};
}
