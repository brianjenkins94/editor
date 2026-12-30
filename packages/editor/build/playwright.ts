import type { Plugin } from "vite";
import { devices, expectModule, pageScript } from "@brianjenkins94/playwright/page-script";

const exported = (value: unknown): string => `export default ${JSON.stringify(value)};`;

// What's Playwright's own, from the installed one: what the shell drives a preview's page with, the devices a config names,
// and `expect`.
const MODULES: Record<string, () => string> = {
	"editor:playwright-page-script": () => exported(pageScript()),
	"editor:playwright-devices": () => exported(devices()),
	"editor:playwright-expect": expectModule
};

export function playwrightPlugin(): Plugin {
	return {
		"name": "editor-playwright",
		"resolveId": (id) => (id in MODULES
			? "\0" + id
			: undefined),
		"load": (id) => (id.startsWith("\0") && id.slice(1) in MODULES
			? MODULES[id.slice(1)]()
			: undefined)
	};
}
