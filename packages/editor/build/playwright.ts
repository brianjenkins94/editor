import type { Plugin } from "vite";
import { devices, pageScript } from "@brianjenkins94/playwright/page-script";

// What's Playwright's own, from the installed playwright-core: what the shell drives a preview's page with, and the devices
// a config names.
const MODULES: Record<string, () => unknown> = {
	"editor:playwright-page-script": pageScript,
	"editor:playwright-devices": devices
};

export function playwrightPlugin(): Plugin {
	return {
		"name": "editor-playwright",
		"resolveId": (id) => (id in MODULES ? "\0" + id : undefined),
		"load": (id) => (id.startsWith("\0") && id.slice(1) in MODULES ? `export default ${JSON.stringify(MODULES[id.slice(1)]())};` : undefined)
	};
}
