import type { Machine } from "./machine";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import ts from "typescript";
import { Imported, NotYet, notYet, property, Scope } from "./bindings";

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

// (and what require finds: Node's CommonJS takes a .json file and leaves its extension out)
export const REQUIRED = [...CANDIDATES, ".cjs", ".json"];

// A data: URL's module text, as Node imports `data:text/javascript,…`: percent-encoded, or base64.
function dataText(specifier: string): string {
	const comma = specifier.indexOf(",");
	const [type, ...parameters] = specifier.slice("data:".length, comma).split(";");

	if (comma === -1 || type !== "text/javascript") {
		throw new NotYet(`A data: URL of ${type} is not yet implemented.`);
	}

	const body = specifier.slice(comma + 1);

	return parameters.includes("base64")
		? new TextDecoder().decode(Uint8Array.from(atob(body), (character) => character.charCodeAt(0)))
		: decodeURIComponent(body);
}

// What a CommonJS file's own `module` is.
export interface CommonJs { "exports": unknown; "id": string; "filename": string; "loaded": boolean; "children": unknown[]; "paths": string[] }

function awaitsAtTop(node: ts.Node): boolean {
	return ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined) || (!ts.isFunctionLike(node) && !ts.isClassLike(node) && ts.forEachChild(node, awaitsAtTop) === true);
}

function typeAround(file: string): string | undefined {
	for (let folder = path.posix.dirname(file); ; folder = path.posix.dirname(folder)) {
		if (fs.existsSync(`${folder}/package.json`)) {
			return (JSON.parse(fs.readFileSync(`${folder}/package.json`)) as { "type"?: string }).type;
		}

		// (the root, a drive's where Node runs this)
		if (!folder.slice(1).includes("/")) {
			return undefined;
		}
	}
}

// Whether a file is CommonJS, as Node tells one: by its extension, then by having none of an ES module's syntax in a package
// that isn't `"type": "module"`. One that uses nothing CommonJS gives it runs the same as either, so it's an ES module here.
function isCommonJs(file: string, sourceFile: ts.SourceFile): boolean {
	if (/\.c[jt]s$/u.test(file)) {
		return true;
	}

	return !/\.m[jt]s$/u.test(file)
		&& /\b(?:require|module|exports|__filename|__dirname)\b/u.test(sourceFile.text)
		&& !/\bimport\.meta\b/u.test(sourceFile.text)
		&& !sourceFile.statements.some((statement) => ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement) || (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true) || awaitsAtTop(statement))
		&& typeAround(file) !== "module";
}

// (TypeScript makes a tree of code that doesn't parse, which isn't what was written: no engine runs a file with one)
function refuseUnparsed(sourceFile: ts.SourceFile): void {
	const [wrong] = (sourceFile as unknown as { "parseDiagnostics": ts.Diagnostic[] }).parseDiagnostics;

	if (wrong !== undefined) {
		const { line, character } = sourceFile.getLineAndCharacterOfPosition(wrong.start);

		throw new SyntaxError(`${ts.flattenDiagnosticMessageText(wrong.messageText, "\n")} (${sourceFile.fileName}:${String(line + 1)}:${String(character + 1)})`);
	}
}

// A program file, parsed when it's first imported. `meta` is its import.meta, and `namespace` what `import * as` gives:
// each one object, as each read of it is the same.
export class Module {
	public readonly sourceFile: ts.SourceFile;
	public readonly scope: Scope;
	public linked = false;
	public readonly commonJs: CommonJs | undefined;
	public readonly meta: { "url": string; "filename"?: string; "dirname"?: string; "resolve"?: (specifier: string) => string };
	private namespaceObject: object | undefined;
	private exportMap: Map<string, Imported> | undefined;

	// (a data: URL's module has its text from the URL, and its import.meta only the URL, as Node's has)
	public constructor(file: string) {
		const data = file.startsWith("data:");

		// (every file is parsed as an ES module, as Node runs a `"type": "module"` package's, so `await` at the top is one even in a
		// file that imports nothing: as TypeScript's `moduleDetection: "force"` has it)
		this.sourceFile = ts.createSourceFile(file, data
			? dataText(file)
			: fs.readFileSync(file), {
			"languageVersion": ts.ScriptTarget.Latest,
			"setExternalModuleIndicator": function(sourceFile) {
				(sourceFile as { "externalModuleIndicator"?: unknown }).externalModuleIndicator = true;
			}
		}, true);
		refuseUnparsed(this.sourceFile);
		this.commonJs = !data && isCommonJs(file, this.sourceFile)
			? {
					"exports": {},
					"id": file,
					"filename": file,
					"loaded": false,
					"children": [],
					"paths": []
				}
			: undefined;
		// (what CommonJS gives a file is around it, as the function Node wraps it in has it)
		this.scope = this.commonJs === undefined
			? new Scope()
			: new Scope(new Scope(undefined, { "this": this.commonJs.exports }));
		this.meta = data
			? { "url": file }
			: {
					"url": url.pathToFileURL(file).href,
					"filename": file,
					"dirname": path.posix.dirname(file)
				};
	}

	// Its exported names, each read where it's exported from when it's read, so it's live, as a module namespace is.
	public namespace(machine: Machine): object {
		if (this.namespaceObject !== undefined) {
			return this.namespaceObject;
		}

		const namespace = Object.create(null) as object;
		const exported = this.exports(machine);

		// (a namespace's names are in order, as ES sorts them)
		for (const name of [
			...exported.keys()
		].toSorted()) {
			Object.defineProperty(namespace, name, {
				"enumerable": true,
				"get": () => machine.read(exported.get(name))
			});
		}

		Object.defineProperty(namespace, Symbol.toStringTag, { "value": "Module" });
		this.namespaceObject = Object.preventExtensions(namespace);

		return this.namespaceObject;
	}

	// Where each name it exports is read from: a binding of its own (`export default`'s is named `default`, which no
	// binding of the program's can be), another module's export, or a package's. `export *` adds what the other
	// module exports, but its default and the names this one exports itself.
	public exports(machine: Machine): Map<string, Imported> {
		if (this.exportMap !== undefined) {
			return this.exportMap;
		}

		const map = new Map<string, Imported>();
		const stars: (Module | object)[] = [];

		// (kept before `export *` is followed, so a cycle of them ends here)
		this.exportMap = map;

		for (const statement of this.sourceFile.statements) {
			if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
				const { exportClause, moduleSpecifier } = statement;
				const source = moduleSpecifier === undefined
					? this.scope
					: machine.source((moduleSpecifier as ts.StringLiteral).text, this.sourceFile.fileName);

				if (exportClause === undefined) {
					stars.push(source);
				} else if (ts.isNamespaceExport(exportClause)) {
					throw notYet(exportClause);
				} else {
					for (const element of exportClause.elements.filter((each) => !each.isTypeOnly)) {
						map.set(element.name.text, new Imported(source, (element.propertyName ?? element.name).text));
					}
				}
			} else {
				for (const name of declaredExports(statement)) {
					map.set(name, new Imported(this.scope, name === "default"
						? (statement as ts.FunctionDeclaration).name?.text ?? "default"
						: name));
				}
			}
		}

		for (const from of stars) {
			const names = from instanceof Module
				? [
						...from.exports(machine).keys()
					]
				: Object.keys(from);

			for (const name of names.filter((each) => each !== "default" && !map.has(each))) {
				map.set(name, new Imported(from, name));
			}
		}

		return map;
	}
}

// What a statement declares and exports, by the names it exports: `default` for `export default`.
function declaredExports(statement: ts.Statement): string[] {
	const modifiers = ts.canHaveModifiers(statement)
		? ts.getModifiers(statement) ?? []
		: [];

	if (ts.isExportAssignment(statement) && statement.isExportEquals === true) {
		throw notYet(statement);
	}

	if (ts.isExportAssignment(statement) || modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
		return ["default"];
	}

	if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
		return [];
	}

	if (ts.isVariableStatement(statement)) {
		return statement.declarationList.declarations.flatMap((declaration) => namesOf(declaration.name));
	}

	return (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined
		? [statement.name.text]
		: [];
}

// The names a declaration binds: an identifier's, or each of a pattern's.
function namesOf(name: ts.BindingName): string[] {
	if (ts.isIdentifier(name)) {
		return [name.text];
	}

	return (name.elements as ts.NodeArray<ts.ArrayBindingElement>).flatMap((element) => (ts.isOmittedExpression(element)
		? []
		: namesOf(element.name)));
}

// A file a relative specifier names: its query or hash, as `./realm.js?raw` has, isn't part of the file's name, as Node's
// file URLs have it.
export function resolve(specifier: string, from: string, extensions: string[] = CANDIDATES): string {
	const base = path.join(path.dirname(from), specifier.replace(/[?#].*$/su, "")).replaceAll("\\", "/");
	const file = extensions.map((extension) => base + extension).find(function(candidate) {
		try {
			return fs.statSync(candidate).isFile();
		} catch {
			return false;
		}
	});

	if (file === undefined) {
		throw Object.assign(new Error(`Cannot find module '${specifier}' imported from ${from}`), { "code": "MODULE_NOT_FOUND" });
	}

	return file;
}

const NAMESPACES = new WeakMap<object, object>();

// What `import * as` and `import()` give of a package: an ES module's namespace, or one compiled from it (`__esModule`),
// as it is, and a CommonJS package's names with `default` all it exports, its own `default` too, as Node has it, so
// `(await import("typescript")).default` is TypeScript. Each name is read from the package when it's read.
export function packageNamespace(from: object): object {
	if (Object.prototype.toString.call(from) === "[object Module]" || property(from, "__esModule") === true) {
		return from;
	}

	let namespace = NAMESPACES.get(from);

	if (namespace === undefined) {
		namespace = Object.create(null) as object;

		for (const name of Object.keys(from).filter((each) => each !== "default")) {
			Object.defineProperty(namespace, name, {
				"get": () => (from as Record<string, unknown>)[name],
				"enumerable": true
			});
		}

		Object.defineProperty(namespace, "default", { "value": from, "enumerable": true });
		Object.defineProperty(namespace, Symbol.toStringTag, { "value": "Module" });
		NAMESPACES.set(from, Object.preventExtensions(namespace));
	}

	return namespace;
}

// What an import binds, each read from the module's or package's export when it's used. A package's default is its
// `default` if it was an ES module, and otherwise all it exports, as Node has it; its namespace is packageNamespace's.
export function bindImports(declaration: ts.ImportDeclaration, from: Module | object, scope: Scope, machine: Machine): void {
	const { importClause } = declaration;
	const named = importClause?.namedBindings;

	if (importClause?.name !== undefined) {
		scope.bindings.set(importClause.name.text, from instanceof Module || property(from, "__esModule") === true
			? new Imported(from, "default")
			: from);
	}

	if (named !== undefined && ts.isNamespaceImport(named)) {
		scope.bindings.set(named.name.text, from instanceof Module
			? from.namespace(machine)
			: packageNamespace(from));

		return;
	}

	for (const element of (named as ts.NamedImports | undefined)?.elements ?? []) {
		if (!element.isTypeOnly) {
			scope.bindings.set(element.name.text, new Imported(from, (element.propertyName ?? element.name).text));
		}
	}
}
