import type { Place, Site } from "almostnode/instrument";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";

// (how many times a page breakpoint keeps, and how long after a hit what it kept is told)
const MAX_HITS = 20;
const STOP_REPORT_MS = 150;

// (named apart, so a bundle doesn't take TypeScript in: only Node compiles here)
const TYPESCRIPT = "typescript";

// A module's JavaScript, as a realm runs it from text: its types gone, and its comments.
export function scriptOf(ts: typeof import("typescript"), code: string): string {
	return ts.transpileModule(code, {
		"compilerOptions": {
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"removeComments": true
		}
	}).outputText;
}

// What counts an instrumented module's statements in its realm (shared/evidence-realm.ts), and answers on the coverage
// channel what ran (shared/coverage.ts). A realm's name starts with its tag, or with its editor's name without one,
// so whoever asks can tell its realms from the others. A page breakpoint's line keeps what was in scope each time it ran, and the event being handled, and
// tells them on the same channel (F-60, workbench/dev-server/page-stops.ts). Each realm runs the module's JavaScript, as text: a
// bundle has it from its `?script` (build/coverage.ts), and Node, which can't import that, compiles the file as it does.
function textOf(bundled: { "default"?: unknown } | undefined, ts: typeof import("typescript") | undefined, file: string): string {
	return (typeof bundled?.default === "string"
		? bundled.default
		: scriptOf(ts, fs.readFileSync(url.fileURLToPath(new URL(file, import.meta.url))))).replaceAll("\r", "").replace(/^export /mu, "").replaceAll(/^[\t ]+/gmu, "").replaceAll(/\n+/gu, "\n").trim();
}

const [realm, sampler, values] = await Promise.all([
	import("./evidence-realm?script" as string),
	import("./sampler?script" as string),
	import("./values-realm?script" as string)
]).catch(() => []) as { "default"?: unknown }[];
const compiler = typeof realm?.default === "string"
	? undefined
	: (await import(/* @vite-ignore */ TYPESCRIPT) as { "default": typeof import("typescript") }).default;
const REALM = textOf(realm, compiler, "./evidence-realm.ts");
const SAMPLER = textOf(sampler, compiler, "./sampler.ts");
const VALUES = textOf(values, compiler, "./values-realm.ts");

// The lines in front of an instrumented module (almostnode/instrument): they count what the module runs in its realm, and
// tell its values, if it's told where they are (F-87).
export function preludeOf(name: string, version: string, sites: Site[], tag = "", seen?: { "places": Place[]; "functions": Place[] }): string {
	const table = JSON.stringify(sites.map((site) => [
		site.kind,
		...site.start,
		...site.end
	]));

	return `globalThis.__evidence ??= (${REALM})(${JSON.stringify(tag)}, ${String(MAX_HITS)}, ${String(STOP_REPORT_MS)}, ${SAMPLER});\nconst __ev = globalThis.__evidence.module(${JSON.stringify(name)}, ${JSON.stringify(version)}, ${table});${seen === undefined
		? ""
		: `\nglobalThis.__values ??= (${VALUES})(globalThis.__evidence);\nObject.assign(__ev, globalThis.__values(${[
			name,
			version,
			seen.places,
			seen.functions
		].map((each) => JSON.stringify(each)).join(", ")}));\nconst __evc = __ev.c();`}`;
}
