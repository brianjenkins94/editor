import type { Diagnostic, Node, SourceFile, TransformerFactory } from "typescript";
import { isEntry } from "@brianjenkins94/util/env";
import { blobOid } from "../../shared/blob-oid";
import { preludeOf } from "../../shared/evidence-runtime";

// (an inline source map's generated lines, `lines` further down: the lines a prelude takes in front)
function shifted(code: string, lines: number): string {
	return code.replace(/(\/\/# sourceMappingURL=data:application\/json;base64,)([A-Za-z0-9+/=]+)\s*$/u, function(_, start: string, encoded: string) {
		const map = JSON.parse(atob(encoded)) as { "mappings": string };

		return start + btoa(JSON.stringify({ ...map, "mappings": ";".repeat(lines) + map.mappings }));
	});
}

// What a page's own server makes of its modules: the runtime its JSX calls (or `preserve`, for a server that compiles it
// itself), and the address of an import, where it isn't the one written.
export interface PageOptions { "jsx"?: string; "resolve"?: (specifier: string) => Promise<string | undefined> }

// (each import of a module's that's found elsewhere, and where that is)
async function importsPlaced(ts: typeof import("typescript"), code: string, resolve: PageOptions["resolve"]): Promise<Map<string, string>> {
	const found = new Map<string, string>();

	for (const { fileName } of resolve === undefined
		? []
		: ts.preProcessFile(code, true, true).importedFiles) {
		const at = await resolve(fileName);

		if (at !== undefined) {
			found.set(fileName, at);
		}
	}

	return found;
}

// A package's module, already JavaScript, with its imports written as where they are, and the rest as it was.
export async function placed(code: string, resolve: PageOptions["resolve"]): Promise<string> {
	const { "default": ts } = await import("typescript");
	const found = await importsPlaced(ts, code, resolve);
	let output = "";
	let from = 0;

	for (const { fileName, pos } of ts.preProcessFile(code, true, false).importedFiles) {
		// (one with an escape in it isn't its name between two quotes, and is left as it is)
		if (found.has(fileName) && code.startsWith(fileName, pos + 1)) {
			output += code.slice(from, pos) + JSON.stringify(found.get(fileName));
			from = pos + fileName.length + 2;
		}
	}

	return output + code.slice(from);
}

// (a module's imports, each that's found elsewhere written as where that is)
async function readdressed(ts: typeof import("typescript"), code: string, resolve: PageOptions["resolve"]): Promise<TransformerFactory<SourceFile> | undefined> {
	const found = await importsPlaced(ts, code, resolve);

	if (found.size === 0) {
		return undefined;
	}

	return (context) => function(file) {
		function imported(node: Node): boolean {
			const { parent } = ts.getOriginalNode(node);

			return parent !== undefined && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword));
		}

		return ts.visitNode(file, function visit(node: Node): Node {
			return ts.isStringLiteral(node) && found.has(node.text) && imported(node)
				? context.factory.createStringLiteral(found.get(node.text))
				: ts.visitEachChild(node, visit, context);
		}) as SourceFile;
	};
}

// (TypeScript makes something of code that doesn't parse, which runs and isn't what was written: it's refused, saying where)
function refuseUnparsed(ts: typeof import("typescript"), name: string, diagnostics: readonly Diagnostic[]): void {
	const wrong = diagnostics.find(({ file }) => file !== undefined);

	if (wrong !== undefined) {
		const { line, character } = wrong.file.getLineAndCharacterOfPosition(wrong.start);

		throw new SyntaxError(`${name}:${String(line + 1)}:${String(character + 1)}: ${ts.flattenDiagnosticMessageText(wrong.messageText, "\n")}`);
	}
}

// A module that isn't a file of the workspace's, a page's inline script or what a plugin made: TypeScript's emit, with each
// import where `resolve` has it, and nothing counted.
export async function plain(code: string, name: string, resolve: PageOptions["resolve"]): Promise<string> {
	const { "default": ts } = await import("typescript");
	const addressed = await readdressed(ts, code, resolve);

	const { diagnostics, outputText } = ts.transpileModule(code, {
		"fileName": name,
		"reportDiagnostics": true,
		"compilerOptions": { "module": ts.ModuleKind.ESNext, "target": ts.ScriptTarget.ESNext },
		"transformers": {
			"after": addressed === undefined
				? []
				: [addressed]
		}
	});

	refuseUnparsed(ts, name, diagnostics);

	return outputText;
}

// A module of the workspace's as its page loads it: TypeScript's emit, with a counter on each statement (F-41's
// `preview`: coverage) and its values told (F-87), named by its path in the workspace, and counted in a realm whose name starts with `tag`. Each
// of `stops`' lines (1-based) keeps what was in scope each time it ran (F-60).
export async function compiled(code: string, name: string, tag: string, stops: number[] = [], { jsx = "react", resolve }: PageOptions = {}): Promise<{ "code": string; "version": string }> {
	const [{ "default": ts }, { instrument }] = await Promise.all([import("typescript"), import("almostnode/instrument")]);
	const version = await blobOid(code);
	const sites = instrument(new Set(stops), true);
	const addressed = await readdressed(ts, code, resolve);
	const { diagnostics, "outputText": output } = ts.transpileModule(code, {
		"fileName": name,
		"reportDiagnostics": true,
		"compilerOptions": {
			...jsx === "preserve"
				? { "jsx": ts.JsxEmit.Preserve }
				: { "jsx": ts.JsxEmit.ReactJSX, "jsxImportSource": jsx },
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"inlineSourceMap": true,
			"inlineSources": true,
			"esModuleInterop": true,
			"useDefineForClassFields": true
		},
		"transformers": {
			"before": [sites.before],
			"after": addressed === undefined
				? []
				: [addressed]
		}
	});

	refuseUnparsed(ts, name, diagnostics);

	const prelude = preludeOf(name, version, sites.sites(), tag, sites);

	return { "code": prelude + "\n" + shifted(output, prelude.split("\n").length), "version": version };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A package's module has where its imports are, as Vite's have, and is otherwise as it was: its lines, and the same text
	// where it's no import.
	assert.equal(await placed([
		"import ms from \"ms\"; export * from './said';",
		"// import \"ms\"",
		"const text = \"ms\", later = await import(\"ms\");"
	].join("\n"), async (specifier) => (specifier === "ms"
		? "/at/ms.js"
		: undefined)), [
		"import ms from \"/at/ms.js\"; export * from './said';",
		"// import \"ms\"",
		"const text = \"ms\", later = await import(\"/at/ms.js\");"
	].join("\n"));
}
