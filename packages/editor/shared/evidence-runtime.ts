import type { Site } from "almostnode/instrument";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";

// (how many times a page breakpoint keeps, and how long after a hit what it kept is told)
const MAX_HITS = 20;
const STOP_REPORT_MS = 150;

// What counts an instrumented module's statements in its realm (shared/evidence-realm.js), and answers on the coverage
// channel what ran (shared/coverage.ts). A realm's name starts with its tag, or with its editor's name without one,
// so whoever asks can tell its realms from the others. A page breakpoint's line keeps what was in scope each time it ran, and the event being handled, and
// tells them on the same channel (F-60, workbench/page-stops.ts). Each realm runs the module's text: a bundle has it as
// a string (Vite's ?raw), and Node, where the same import runs the module itself, reads its file.
const loaded = (await import("./evidence-realm.js?raw") as { "default"?: unknown }).default;
const REALM = (typeof loaded === "string"
	? loaded
	: fs.readFileSync(url.fileURLToPath(new URL("./evidence-realm.js", import.meta.url)))).replaceAll("\r", "").replace(/^export /mu, "").replaceAll(/^\t+/gmu, "").replaceAll(/\n+/gu, "\n").trim();

// The lines in front of an instrumented module (almostnode/instrument): they count what the module runs in its realm.
export function preludeOf(name: string, version: string, sites: Site[], tag = ""): string {
	const table = JSON.stringify(sites.map((site) => [
		site.kind,
		...site.start,
		...site.end
	]));

	return `globalThis.__evidence ??= (${REALM})(${JSON.stringify(tag)}, ${String(MAX_HITS)}, ${String(STOP_REPORT_MS)});\nconst __ev = globalThis.__evidence.module(${JSON.stringify(name)}, ${JSON.stringify(version)}, ${table});`;
}
