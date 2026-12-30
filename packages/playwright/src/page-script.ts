import { createRequire } from "node:module";

import * as fs from "@brianjenkins94/util/fs";

// (playwright-core is playwright's own, not this package's)
const core = () => createRequire(createRequire(import.meta.url).resolve("playwright/package.json"));

export const devices = (): Record<string, unknown> => (core()("playwright-core") as { "devices": Record<string, unknown> }).devices;

// (of Node's modules, those a run's worker has: expect.ts stands in for the others it asks for)
const IN_A_WORKER = ["path", "url", "util"];

// How Playwright reads a snapshot written in a test, given a YAML parser, as its bundle has it: the modules that do,
// which come one after the other.
function ariaParser(): string {
	const bundle = fs.readFileSync(core().resolve("playwright-core/lib/coreBundle"));
	const start = bundle.indexOf("// packages/isomorphic/ariaSnapshot.ts");
	const end = bundle.indexOf("// packages/isomorphic/ariaSnapshotRenderer.ts");
	const text = bundle.slice(start, end);

	if (start === -1 || !text.includes("function parseAriaSnapshotUnsafe(") || !text.includes("init_ariaSnapshot = __esm(")) {
		throw new Error("Unable to find how Playwright reads an aria snapshot in playwright-core.");
	}

	return [
		"const parseAriaSnapshot = (() => {",
		"const __esm = (parts) => { let made = false; return () => { if (!made) { made = true; Object.values(parts).forEach((part) => part()); } }; };",
		text,
		"init_ariaSnapshot();",
		"return parseAriaSnapshotUnsafe;",
		"})();"
	].join("\n");
}

// Playwright's own `expect`, as the installed playwright carries it, in a CommonJS bundle: a module whose default runs it,
// given what it takes from playwright-core (expect.ts).
export function expectModule(): string {
	const bundle = fs.readFileSync(createRequire(import.meta.url).resolve("playwright/package.json").replace(/package\.json$/u, "lib/matchers/expect.js"));
	const used = new Set([...bundle.matchAll(/\brequire\("(?:node:)?(?<name>[a-z_/]+)"\)/gu)].map(({ groups }) => groups["name"]).filter((name) => IN_A_WORKER.includes(name)));

	return [
		...[...used].map((name, at) => `import node${String(at)} from "node:${name}";`),
		`const node = { ${[...used].map((name, at) => `${JSON.stringify(name)}: node${String(at)}`).join(", ")} };`,
		ariaParser(),
		"export default function (core) {",
		"const module = { exports: {} };",
		"(function (module, exports, require, process, global) {",
		bundle,
		"})(module, module.exports, (name) => core[name.replace(/^node:/u, \"\")] ?? node[name.replace(/^node:/u, \"\")], core.process, {});",
		"return { ...module.exports, parseAriaSnapshot };",
		"}"
	].join("\n");
}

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
