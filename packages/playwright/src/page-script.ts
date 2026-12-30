import { createRequire } from "node:module";

import * as fs from "@brianjenkins94/util/fs";

// (playwright-core is playwright's own, not this package's)
const core = () => createRequire(createRequire(import.meta.url).resolve("playwright/package.json"));

export const devices = (): Record<string, unknown> => (core()("playwright-core") as { "devices": Record<string, unknown> }).devices;

// Playwright's own page script, which it runs in every page it drives, as the installed playwright-core carries it: a
// string in its bundle, which exports no way to it.
export function pageScript(): string {
	const bundle = fs.readFileSync(core().resolve("playwright-core/lib/coreBundle"));
	const start = bundle.indexOf("src/generated/injectedScriptSource.ts\"() {");
	const written = /\bsource\d* = ('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`);/su.exec(start === -1 ? "" : bundle.slice(start, start + 1_000_000))?.[1];

	if (written === undefined) {
		throw new Error("Unable to find Playwright's page script in playwright-core.");
	}

	// eslint-disable-next-line no-eval -- a string's literal in the installed package, read as the program it's from reads it
	return (0, eval)(written) as string;
}
