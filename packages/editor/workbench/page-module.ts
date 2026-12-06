import { preludeOf } from "../shared/evidence-runtime";
import { blobOid } from "./git-engine";

// (an inline source map's generated lines, one further down: the line a prelude takes in front)
function shifted(code: string): string {
	return code.replace(/(\/\/# sourceMappingURL=data:application\/json;base64,)([A-Za-z0-9+/=]+)\s*$/u, function(_, start: string, encoded: string) {
		const map = JSON.parse(atob(encoded)) as { "mappings": string };

		return start + btoa(JSON.stringify({ ...map, "mappings": ";" + map.mappings }));
	});
}

// A module of the workspace's as its page loads it: TypeScript's emit, with a counter on each statement (F-41's
// `preview`: coverage), named by its path in the workspace, and counted in a realm whose name starts with `tag`. Each
// of `stops`' lines (1-based) keeps what was in scope each time it ran (F-60).
export async function compiled(code: string, name: string, tag: string, stops: number[] = []): Promise<{ "code": string; "version": string }> {
	const [{ "default": ts }, { instrument }] = await Promise.all([import("typescript"), import("almostnode/instrument")]);
	const version = await blobOid(code);
	const sites = instrument(name, version, "coverage", new Set(stops));
	const output = ts.transpileModule(code, {
		"fileName": name,
		"compilerOptions": {
			"jsx": ts.JsxEmit.ReactJSX,
			"jsxImportSource": "react",
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"inlineSourceMap": true,
			"inlineSources": true,
			"esModuleInterop": true,
			"useDefineForClassFields": true
		},
		"transformers": {
			"before": [sites.before]
		}
	}).outputText;

	// (its own line in front, so its source map moves down one)
	return { "code": preludeOf(name, version, sites.sites(), tag) + "\n" + shifted(output), "version": version };
}
