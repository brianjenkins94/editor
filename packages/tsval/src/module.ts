import type { Machine } from "./machine";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import ts from "typescript";
import { Imported, notYet, property, Scope } from "./bindings";

// As TypeScript's bundler resolution finds a relative import: `./feature` is feature.ts, or feature/index.ts once it's a folder.
const CANDIDATES = [
	"",
	".ts",
	".tsx",
	".js",
	".mjs",
	"/index.ts",
	"/index.js"
];

// A program file, parsed when it's first imported. `meta` is its import.meta, and `namespace` what `import * as` gives:
// each one object, as each read of it is the same.
export class Module {
	public readonly sourceFile: ts.SourceFile;
	public readonly scope = new Scope();
	public linked = false;
	public readonly meta: { "url": string; "filename": string; "dirname": string };
	private exports: object | undefined;

	public constructor(file: string) {
		this.sourceFile = ts.createSourceFile(file, fs.readFileSync(file), ts.ScriptTarget.Latest, true);
		this.meta = {
			"url": url.pathToFileURL(file).href,
			"filename": file,
			"dirname": path.posix.dirname(file)
		};
	}

	// Its exported names, each read from its scope when it's read, so it's live, as a module namespace is.
	public namespace(machine: Machine): object {
		if (this.exports !== undefined) {
			return this.exports;
		}

		const namespace = Object.create(null) as object;

		// (a namespace's names are in order, as ES sorts them)
		for (const name of exportedNames(this.sourceFile).toSorted()) {
			Object.defineProperty(namespace, name, {
				"enumerable": true,
				"get": () => machine.lookup(name, this.scope)
			});
		}

		Object.defineProperty(namespace, Symbol.toStringTag, { "value": "Module" });
		this.exports = Object.preventExtensions(namespace);

		return this.exports;
	}
}

// What a module exports, by name: its exported declarations, and the names its re-exports give.
function exportedNames(sourceFile: ts.SourceFile): string[] {
	const names: string[] = [];

	for (const statement of sourceFile.statements) {
		const modifiers = ts.canHaveModifiers(statement)
			? ts.getModifiers(statement) ?? []
			: [];

		const exported = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

		if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
			throw new Error("A module's default export is not yet implemented.");
		}

		if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
			names.push(...statement.exportClause.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text));
		} else if (exported && ts.isVariableStatement(statement)) {
			names.push(...statement.declarationList.declarations.map((declaration) => (declaration.name as ts.Identifier).text));
		} else if (exported && (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) {
			names.push(statement.name.text);
		}
	}

	return names;
}

export function resolve(specifier: string, from: string): string {
	const base = path.join(path.dirname(from), specifier).replaceAll("\\", "/");
	const file = CANDIDATES.map((extension) => base + extension).find(function(candidate) {
		try {
			return fs.statSync(candidate).isFile();
		} catch {
			return false;
		}
	});

	if (file === undefined) {
		throw new Error(`Cannot find module '${specifier}' imported from ${from}`);
	}

	return file;
}

// A package's default is its `default` if it was an ES module, and otherwise all it exports, as Node has it; its
// namespace is what it exports.
export function bindImports(declaration: ts.ImportDeclaration, from: Module | object, scope: Scope, machine: Machine): void {
	const source = from instanceof Module
		? from.scope
		: from;
	const { importClause } = declaration;
	const named = importClause?.namedBindings;

	if (importClause?.name !== undefined) {
		if (source instanceof Scope) {
			throw notYet(importClause.name);
		}

		scope.bindings.set(importClause.name.text, property(source, "__esModule") === true
			? new Imported(source, "default")
			: source);
	}

	if (named !== undefined && ts.isNamespaceImport(named)) {
		scope.bindings.set(named.name.text, from instanceof Module
			? from.namespace(machine)
			: from);
	} else {
		bindNamed((named as ts.NamedImports | undefined)?.elements ?? [], source, scope);
	}
}

// An import's or a re-export's names: each the exporting module's binding, under the name it's given here.
export function bindNamed(elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[], source: Scope | object, scope: Scope): void {
	for (const element of elements) {
		if (!element.isTypeOnly) {
			scope.bindings.set(element.name.text, new Imported(source, (element.propertyName ?? element.name).text));
		}
	}
}
