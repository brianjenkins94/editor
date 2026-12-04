import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import ts from "typescript";

// `load` is the host's: what a package or a built-in exports, by its specifier and the file importing it. tsval runs
// only the program's own files.
export interface RunOptions { "globals"?: Record<string, unknown>; "load"?: (specifier: string, from: string) => unknown }

// By file, the lines its statements started on (from 0, as TypeScript counts them), and what it threw, if it did.
export interface Run { "ran": Record<string, number[]>; "error"?: unknown }

// A statement keeps what it holds while its body runs, like a loop's iterator, on its frame, so a return that leaves it
// drops it with the frame.
interface Frame { "node": ts.Node; "phase": number; "scope": Scope; "iterator"?: Iterator<unknown> }

type Handler = (machine: Machine, frame: Frame) => void;

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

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

// What the language itself gives every program (ECMAScript's global object): a host's own, like `fetch` or `document`,
// is only what the run is given.
const BUILT_INS = new Set([
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"BigInt",
	"Boolean",
	"DataView",
	"Date",
	"Error",
	"Infinity",
	"JSON",
	"Map",
	"Math",
	"NaN",
	"Number",
	"Object",
	"Promise",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"Uint8Array",
	"URIError",
	"WeakMap",
	"WeakRef",
	"WeakSet",
	"decodeURIComponent",
	"encodeURIComponent",
	"isFinite",
	"isNaN",
	"parseFloat",
	"parseInt",
	"undefined"
]);

function notYet(node: ts.Node) {
	return new Error(KIND_NAMES.get(node.kind) + " is not yet implemented.");
}

// What the editor's coverage counts (almostnode's instrument.ts): a statement that runs, not a declaration made before them.
function counted(node: ts.Statement) {
	return node.kind >= ts.SyntaxKind.FirstStatement && node.kind <= ts.SyntaxKind.LastStatement && !(ts.isVariableStatement(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword));
}

class Scope {
	public readonly bindings = new Map<string, unknown>();
	public readonly parent: Scope | undefined;

	public constructor(parent?: Scope) {
		this.parent = parent;
	}
}

// What an import binds: the exporting module's own binding, or a package's export, read when it's used, so it's live.
class Imported {
	public readonly source: Scope | object;
	public readonly name: string;

	public constructor(source: Scope | object, name: string) {
		this.source = source;
		this.name = name;
	}
}

// A class of the program's own, with the class it extends, evaluated where it's declared.
class Class {
	public readonly declaration: ts.ClassDeclaration;
	public readonly scope: Scope;
	public readonly base: unknown;

	public constructor(declaration: ts.ClassDeclaration, scope: Scope, base: unknown) {
		this.declaration = declaration;
		this.scope = scope;
		this.base = base;
	}
}

class Closure {
	public readonly declaration: ts.FunctionDeclaration | ts.ArrowFunction;
	public readonly scope: Scope;

	public constructor(declaration: ts.FunctionDeclaration | ts.ArrowFunction, scope: Scope) {
		this.declaration = declaration;
		this.scope = scope;
	}
}

// The program's functions are real functions, so the language's built-ins and packages can call them: each is tied to
// its declaration and scope here. tsval calls one by pushing its frames; native code calls the function itself, which
// runs it to its end (Machine.nested).
const CLOSURES = new WeakMap<object, Closure>();

function closure(machine: Machine, declaration: ts.FunctionDeclaration | ts.ArrowFunction, scope: Scope): (...values: unknown[]) => unknown {
	function fn(...values: unknown[]): unknown {
		return machine.nested(CLOSURES.get(fn), values);
	}

	Object.defineProperty(fn, "name", { "value": declaration.name?.text ?? "" });
	Object.defineProperty(fn, "length", { "value": declaration.parameters.filter((parameter) => parameter.initializer === undefined && parameter.dotDotDotToken === undefined).length });
	CLOSURES.set(fn, new Closure(declaration, scope));

	return fn;
}

// A program file, parsed when it's first imported. `meta` is its import.meta, and `namespace` what `import * as` gives:
// each one object, as each read of it is the same.
class Module {
	public readonly sourceFile: ts.SourceFile;
	public readonly scope = new Scope();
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

function property(object: unknown, name: PropertyKey): unknown {
	if (object === undefined || object === null) {
		throw new TypeError(`Cannot read properties of ${object === null
			? "null"
			: "undefined"} (reading '${String(name)}')`);
	}

	return (object as Record<PropertyKey, unknown>)[name];
}

function lexical(list: ts.VariableDeclarationList): void {
	if ((list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
		throw new Error("var is not yet implemented.");
	}
}

// What a declaration names: an identifier, or an array pattern taking what the value iterates, in order.
function bind(name: ts.BindingName, value: unknown, scope: Scope): void {
	if (ts.isIdentifier(name)) {
		scope.bindings.set(name.text, value);

		return;
	}

	if (!ts.isArrayBindingPattern(name)) {
		throw notYet(name);
	}

	const iterator = (value as Iterable<unknown>)[Symbol.iterator]();

	for (const element of name.elements) {
		const next = iterator.next();

		if (ts.isBindingElement(element)) {
			if (element.initializer !== undefined || element.dotDotDotToken !== undefined) {
				throw notYet(element);
			}

			bind(element.name, next.done === true
				? undefined
				: next.value, scope);
		}
	}
}

// A function declared in a module or a block can be called before its declaration is reached.
function hoist(machine: Machine, statements: ts.NodeArray<ts.Statement>, scope: Scope): void {
	for (const statement of statements) {
		if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
			scope.bindings.set(statement.name.text, closure(machine, statement, scope));
		}
	}
}

function done(machine: Machine): void {
	machine.frames.pop();
}

function isBody(node: ts.Node): boolean {
	return ts.isFunctionLike(node.parent) && (node.parent as ts.FunctionLikeDeclaration).body === node;
}

function wrapped(machine: Machine, frame: Frame): void {
	if (frame.phase === 0) {
		machine.enter((frame.node as ts.ParenthesizedExpression | ts.AsExpression).expression);
		frame.phase = 1;
	} else {
		machine.leave(machine.values.pop());
	}
}

// An assignment evaluates where it writes (phases 0 and 1: an element's object and key), then what it writes.
function assign(machine: Machine, frame: Frame): void {
	const { left, operatorToken, right } = frame.node as ts.BinaryExpression;

	if (!ts.isElementAccessExpression(left)) {
		throw notYet(left);
	}

	const operator = operatorToken.kind;

	if (operator !== ts.SyntaxKind.EqualsToken && operator !== ts.SyntaxKind.QuestionQuestionEqualsToken) {
		throw notYet(operatorToken);
	}

	if (frame.phase === 0) {
		machine.enter(left.expression);
	} else if (frame.phase === 1) {
		machine.enter(left.argumentExpression);
	} else if (frame.phase === 2 && operator === ts.SyntaxKind.EqualsToken) {
		machine.enter(right);
	} else if (frame.phase === 2) {
		const [object, key] = machine.values.slice(-2) as [unknown, PropertyKey];
		const value = property(object, key);

		// (`??=` writes only where what's there is nullish, and is otherwise what's there)
		if (value !== undefined && value !== null) {
			machine.values.splice(-2);
			machine.leave(value);

			return;
		}

		machine.enter(right);
	} else {
		const value = machine.values.pop();
		const [object, key] = machine.values.splice(-2) as [Record<PropertyKey, unknown>, PropertyKey];

		object[key] = value;
		machine.leave(value);

		return;
	}

	frame.phase += 1;
}

function resolve(specifier: string, from: string): string {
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
function bindImports(declaration: ts.ImportDeclaration, from: Module | object, scope: Scope, machine: Machine): void {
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
function bindNamed(elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[], source: Scope | object, scope: Scope): void {
	for (const element of elements) {
		if (!element.isTypeOnly) {
			scope.bindings.set(element.name.text, new Imported(source, (element.propertyName ?? element.name).text));
		}
	}
}

const HANDLERS = new Map<ts.SyntaxKind, Handler>([
	// Phase 0 links the module: its functions are declared and its imports bound before any statement runs, and the files
	// it imports run first, each once. Then one phase per statement.
	[
		ts.SyntaxKind.SourceFile,
		function(machine, frame) {
			const { statements } = frame.node as ts.SourceFile;

			if (frame.phase === 0) {
				machine.link(frame.node as ts.SourceFile, frame.scope);
				frame.phase = 1;

				return;
			}

			if (frame.phase - 1 < statements.length) {
				machine.statement(statements[frame.phase - 1]);
				frame.phase += 1;
			} else {
				machine.frames.pop();
			}
		}
	],
	// What linking or hoisting did before any statement ran, or is only a type: nothing is left to do when it is reached.
	[ts.SyntaxKind.ImportDeclaration, done],
	[ts.SyntaxKind.ExportDeclaration, done],
	[ts.SyntaxKind.FunctionDeclaration, done],
	[ts.SyntaxKind.InterfaceDeclaration, done],
	[ts.SyntaxKind.TypeAliasDeclaration, done],
	// Phase 1 has what it iterates, and keeps its iterator. Each phase after takes the next value into a scope of its own,
	// as `const` and `let` are per iteration, and runs the body in it.
	[
		ts.SyntaxKind.ForOfStatement,
		function(machine, frame) {
			const { awaitModifier, initializer, expression, statement } = frame.node as ts.ForOfStatement;

			if (awaitModifier !== undefined) {
				throw notYet(awaitModifier);
			}

			if (!ts.isVariableDeclarationList(initializer)) {
				throw notYet(initializer);
			}

			lexical(initializer);

			if (frame.phase === 0) {
				machine.enter(expression);
				frame.phase = 1;

				return;
			}

			if (frame.phase === 1) {
				frame.iterator = (machine.values.pop() as Iterable<unknown>)[Symbol.iterator]();
				frame.phase = 2;
			}

			const next = frame.iterator.next();

			if (next.done === true) {
				machine.frames.pop();

				return;
			}

			const scope = new Scope(frame.scope);

			bind(initializer.declarations[0].name, next.value, scope);
			machine.statement(statement, scope);
		}
	],
	[
		ts.SyntaxKind.VariableStatement,
		function(machine, frame) {
			const { declarationList } = frame.node as ts.VariableStatement;
			const declaration = declarationList.declarations[Math.floor(frame.phase / 2)];

			lexical(declarationList);

			if (declaration === undefined) {
				machine.frames.pop();

				return;
			}

			if (frame.phase % 2 === 1) {
				bind(declaration.name, machine.values.pop(), frame.scope);
			} else if (declaration.initializer === undefined) {
				machine.values.push(undefined);
			} else {
				machine.enter(declaration.initializer);
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ExpressionStatement,
		function(machine, frame) {
			if (frame.phase === 0) {
				machine.enter((frame.node as ts.ExpressionStatement).expression);
				frame.phase = 1;
			} else {
				machine.values.pop();
				machine.frames.pop();
			}
		}
	],
	// Phase 0 declares the block's functions, in a scope of its own unless it's a function's body, which has the call's.
	// Then one phase per statement. A function's body that runs out is a call that returns undefined.
	[
		ts.SyntaxKind.Block,
		function(machine, frame) {
			const block = frame.node as ts.Block;

			if (frame.phase === 0) {
				if (!isBody(block)) {
					frame.scope = new Scope(frame.scope);
				}

				hoist(machine, block.statements, frame.scope);
			} else if (frame.phase - 1 < block.statements.length) {
				machine.statement(block.statements[frame.phase - 1]);
			} else if (isBody(block)) {
				machine.leave(undefined);

				return;
			} else {
				machine.frames.pop();

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.Parameter,
		function(machine, frame) {
			const { name, initializer } = frame.node as ts.ParameterDeclaration;

			if (frame.phase === 0) {
				machine.enter(initializer);
				frame.phase = 1;
			} else {
				frame.scope.bindings.set((name as ts.Identifier).text, machine.values.pop());
				machine.frames.pop();
			}
		}
	],
	// Phase 1 has the condition's value: the branch it picks replaces the `if`.
	[
		ts.SyntaxKind.IfStatement,
		function(machine, frame) {
			const { expression, thenStatement, elseStatement } = frame.node as ts.IfStatement;

			if (frame.phase === 0) {
				machine.enter(expression);
				frame.phase = 1;

				return;
			}

			const branch = machine.values.pop()
				? thenStatement
				: elseStatement;

			machine.frames.pop();

			if (branch !== undefined) {
				machine.statement(branch);
			}
		}
	],
	// A return leaves every frame of its function, down to its body's, and its value is the call's.
	[
		ts.SyntaxKind.ReturnStatement,
		function(machine, frame) {
			const { expression } = frame.node as ts.ReturnStatement;

			if (frame.phase === 0 && expression !== undefined) {
				machine.enter(expression);
				frame.phase = 1;

				return;
			}

			const value = expression === undefined
				? undefined
				: machine.values.pop();
			let left: Frame;

			do {
				left = machine.frames.pop();
			} while (!isBody(left.node));

			machine.values.push(value);
		}
	],
	// Phase 0 evaluates what it extends, if it does; the class is declared when it's reached, not before, as `let` is.
	[
		ts.SyntaxKind.ClassDeclaration,
		function(machine, frame) {
			const declaration = frame.node as ts.ClassDeclaration;
			const base = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0].expression;

			if (frame.phase === 0) {
				if (base === undefined) {
					machine.values.push(undefined);
				} else {
					machine.enter(base);
				}

				frame.phase = 1;

				return;
			}

			frame.scope.bindings.set(declaration.name.text, new Class(declaration, frame.scope, machine.values.pop()));
			machine.frames.pop();
		}
	],
	[
		ts.SyntaxKind.MetaProperty,
		function(machine, frame) {
			const node = frame.node as ts.MetaProperty;

			if (node.keywordToken !== ts.SyntaxKind.ImportKeyword) {
				throw notYet(node);
			}

			machine.leave(machine.modules.get(node.getSourceFile().fileName).meta);
		}
	],
	// Phase 1 has the object, and phase 2 the key. `a?.[b]` is undefined at a nullish `a`, without evaluating `b`.
	[
		ts.SyntaxKind.ElementAccessExpression,
		function(machine, frame) {
			const node = frame.node as ts.ElementAccessExpression;

			if (frame.phase === 0) {
				machine.enter(node.expression);
			} else if (frame.phase === 1) {
				const object = machine.values.at(-1);

				if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
					machine.values.pop();
					machine.leave(undefined);

					return;
				}

				machine.enter(node.argumentExpression);
			} else {
				const [object, key] = machine.values.splice(-2) as [unknown, PropertyKey];

				machine.leave(property(object, key));

				return;
			}

			frame.phase += 1;
		}
	],
	[ts.SyntaxKind.ParenthesizedExpression, wrapped],
	[ts.SyntaxKind.AsExpression, wrapped],
	// Phase 0 evaluates the constructor, then one phase per argument.
	[
		ts.SyntaxKind.NewExpression,
		function(machine, frame) {
			const { expression, "arguments": args = ts.factory.createNodeArray() } = frame.node as ts.NewExpression;

			if (frame.phase === 0) {
				machine.enter(expression);
			} else if (frame.phase - 1 < args.length) {
				machine.enter(args[frame.phase - 1]);
			} else {
				const values = machine.values.splice(machine.values.length - args.length);
				const constructor = machine.values.pop();

				if (CLOSURES.has(constructor as object) || constructor instanceof Class) {
					throw new TypeError("Constructing a function or class of the program's own is not yet implemented.");
				}

				machine.leave(Reflect.construct(constructor as new (...values: unknown[]) => unknown, values));

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ArrowFunction,
		function(machine, frame) {
			machine.leave(closure(machine, frame.node as ts.ArrowFunction, frame.scope));
		}
	],
	// The callee's object is kept as its `this`: phase 0 evaluates it, 1 reads the method, then one phase per argument.
	[
		ts.SyntaxKind.CallExpression,
		function(machine, frame) {
			const { "expression": callee, "arguments": args } = frame.node as ts.CallExpression;
			const method = ts.isPropertyAccessExpression(callee)
				? callee
				: undefined;

			if (frame.phase === 0) {
				machine.enter(method?.expression ?? callee);
			} else if (frame.phase === 1) {
				const value = machine.values.pop();

				machine.values.push(...method === undefined
					? [undefined, value]
					: [
							value,
							property(value, method.name.text)
						]);
			} else if (frame.phase - 2 < args.length) {
				machine.enter(args[frame.phase - 2]);
			} else {
				const values = machine.values.splice(machine.values.length - args.length);
				const [receiver, fn] = machine.values.splice(-2);

				const own = CLOSURES.get(fn as object);

				if (own !== undefined) {
					machine.frames.pop();
					machine.call(own, values);
				} else {
					machine.leave(Reflect.apply(fn as (...values: unknown[]) => unknown, receiver, values));
				}

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.PropertyAccessExpression,
		function(machine, frame) {
			const node = frame.node as ts.PropertyAccessExpression;

			if (frame.phase === 0) {
				machine.enter(node.expression);
				frame.phase = 1;

				return;
			}

			if (!ts.isIdentifier(node.name)) {
				throw notYet(node.name);
			}

			const object = machine.values.pop();

			if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
				// (`a?.b.c` stops the whole chain at a nullish `a`)
				if (ts.isOptionalChain(node.parent) && (node.parent as ts.PropertyAccessExpression).expression === node) {
					throw new Error("An optional chain of more than one link is not yet implemented.");
				}

				machine.leave(undefined);

				return;
			}

			machine.leave(property(object, node.name.text));
		}
	],
	[
		ts.SyntaxKind.Identifier,
		function(machine, frame) {
			machine.leave(machine.lookup((frame.node as ts.Identifier).text, frame.scope));
		}
	],
	[
		ts.SyntaxKind.TypeOfExpression,
		function(machine, frame) {
			const { expression } = frame.node as ts.TypeOfExpression;

			// (a name nothing declares is "undefined" to `typeof`, where reading it throws)
			if (frame.phase === 0 && ts.isIdentifier(expression) && !machine.declares(expression.text, frame.scope)) {
				machine.leave("undefined");
			} else if (frame.phase === 0) {
				machine.enter(expression);
				frame.phase = 1;
			} else {
				const value = machine.values.pop();

				machine.leave(value instanceof Class
					? "function"
					: typeof value);
			}
		}
	],
	// `&&` evaluates its right side only if its left is truthy: phase 1 has the left's value.
	[
		ts.SyntaxKind.BinaryExpression,
		function(machine, frame) {
			const { left, operatorToken, right } = frame.node as ts.BinaryExpression;
			const operator = operatorToken.kind;

			if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
				assign(machine, frame);

				return;
			}

			const logical = operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken;

			if (frame.phase === 0) {
				machine.enter(left);
			} else if (frame.phase === 1 && logical) {
				const value = machine.values.pop();

				// (a falsy left decides `&&`, and a truthy one `||`)
				if (Boolean(value) === (operator === ts.SyntaxKind.BarBarToken)) {
					machine.leave(value);

					return;
				}

				machine.enter(right);
			} else if (frame.phase === 1) {
				machine.enter(right);
			} else if (logical) {
				machine.leave(machine.values.pop());

				return;
			} else {
				const [one, other] = machine.values.splice(-2);

				if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
					machine.leave(one === other);
				} else if (operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
					machine.leave(one !== other);
				} else if (operator === ts.SyntaxKind.PlusToken) {
					machine.leave((one as string) + (other as string));
				} else if (operator === ts.SyntaxKind.MinusToken) {
					machine.leave((one as number) - (other as number));
				} else {
					throw notYet(operatorToken);
				}

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ConditionalExpression,
		function(machine, frame) {
			const { condition, whenTrue, whenFalse } = frame.node as ts.ConditionalExpression;

			if (frame.phase === 0) {
				machine.enter(condition);
			} else if (frame.phase === 1) {
				machine.enter(machine.values.pop()
					? whenTrue
					: whenFalse);
			} else {
				machine.leave(machine.values.pop());

				return;
			}

			frame.phase += 1;
		}
	],
	// One phase per property: each evaluates its value, and the next sets it.
	[
		ts.SyntaxKind.ObjectLiteralExpression,
		function(machine, frame) {
			const { properties } = frame.node as ts.ObjectLiteralExpression;

			if (frame.phase === 0) {
				machine.values.push({});
			} else {
				const assignment = properties[frame.phase - 1] as ts.PropertyAssignment;
				const value = machine.values.pop();
				const name = assignment.name as ts.StringLiteral | ts.Identifier;

				(machine.values.at(-1) as Record<string, unknown>)[name.text] = value;
			}

			const next = properties[frame.phase];

			if (next === undefined) {
				machine.leave(machine.values.pop());

				return;
			}

			if (!ts.isPropertyAssignment(next)) {
				throw notYet(next);
			}

			if (!ts.isStringLiteral(next.name) && !ts.isIdentifier(next.name)) {
				throw notYet(next.name);
			}

			machine.enter(next.initializer);
			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ArrayLiteralExpression,
		function(machine, frame) {
			const { elements } = frame.node as ts.ArrayLiteralExpression;

			if (frame.phase < elements.length) {
				if (ts.isSpreadElement(elements[frame.phase]) || ts.isOmittedExpression(elements[frame.phase])) {
					throw notYet(elements[frame.phase]);
				}

				machine.enter(elements[frame.phase]);
				frame.phase += 1;
			} else {
				machine.leave(machine.values.splice(machine.values.length - elements.length));
			}
		}
	],
	// One phase per substitution: each evaluates it, and the next adds it and the text after it.
	[
		ts.SyntaxKind.TemplateExpression,
		function(machine, frame) {
			const { head, templateSpans } = frame.node as ts.TemplateExpression;

			if (frame.phase === 0) {
				machine.values.push(head.text);
			} else {
				const value = machine.values.pop();
				const text = machine.values.pop() as string;

				machine.values.push(`${text}${value as string}${templateSpans[frame.phase - 1].literal.text}`);
			}

			if (frame.phase < templateSpans.length) {
				machine.enter(templateSpans[frame.phase].expression);
				frame.phase += 1;
			} else {
				machine.leave(machine.values.pop());
			}
		}
	],
	[
		ts.SyntaxKind.NoSubstitutionTemplateLiteral,
		function(machine, frame) {
			machine.leave((frame.node as ts.NoSubstitutionTemplateLiteral).text);
		}
	],
	[
		ts.SyntaxKind.RegularExpressionLiteral,
		function(machine, frame) {
			const { text } = frame.node as ts.RegularExpressionLiteral;
			const end = text.lastIndexOf("/");

			machine.leave(new RegExp(text.slice(1, end), text.slice(end + 1)));
		}
	],
	[
		ts.SyntaxKind.StringLiteral,
		function(machine, frame) {
			machine.leave((frame.node as ts.StringLiteral).text);
		}
	],
	[
		ts.SyntaxKind.NumericLiteral,
		function(machine, frame) {
			machine.leave(Number((frame.node as ts.NumericLiteral).text.replaceAll("_", "")));
		}
	],
	[
		ts.SyntaxKind.TrueKeyword,
		function(machine) {
			machine.leave(true);
		}
	],
	[
		ts.SyntaxKind.FalseKeyword,
		function(machine) {
			machine.leave(false);
		}
	]
]);

class Machine {
	public readonly frames: Frame[] = [];
	public readonly values: unknown[] = [];
	public readonly globals: Record<string, unknown>;
	public readonly modules = new Map<string, Module>();
	public readonly ran = new Map<string, Set<number>>();

	public readonly load: RunOptions["load"];

	public constructor(globals: Record<string, unknown>, load?: RunOptions["load"]) {
		this.load = load;
		this.globals = globals;

		// The run's globals are the program's global object, so the built-ins go on it, out of its keys as the language's
		// are, and `globalThis` is it.
		for (const name of [...BUILT_INS, "globalThis"]) {
			if (!Object.hasOwn(globals, name)) {
				Object.defineProperty(globals, name, {
					"configurable": true,
					"writable": true,
					"value": name === "globalThis"
						? globals
						: (globalThis as Record<string, unknown>)[name]
				});
			}
		}
	}

	public enter(node: ts.Node, scope = this.frames.at(-1).scope): void {
		this.frames.push({ "node": node, "phase": 0, "scope": scope });
	}

	public leave(value: unknown): void {
		this.frames.pop();
		this.values.push(value);
	}

	public statement(node: ts.Statement, scope = this.frames.at(-1).scope): void {
		if (counted(node)) {
			const sourceFile = node.getSourceFile();
			const lines = this.ran.get(sourceFile.fileName) ?? new Set();

			lines.add(sourceFile.getLineAndCharacterOfPosition(node.getStart()).line);
			this.ran.set(sourceFile.fileName, lines);
		}

		this.enter(node, scope);
	}

	public declares(name: string, scope: Scope): boolean {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				return true;
			}
		}

		return Object.hasOwn(this.globals, name);
	}

	public lookup(name: string, scope: Scope): unknown {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				const value = each.bindings.get(name);

				if (!(value instanceof Imported)) {
					return value;
				}

				return value.source instanceof Scope
					? this.lookup(value.name, value.source)
					: property(value.source, value.name);
			}
		}

		if (Object.hasOwn(this.globals, name)) {
			return this.globals[name];
		}

		throw new ReferenceError(name + " is not defined");
	}

	// (TypeScript names a source file with forward slashes, so every path here is one)
	public module(file: string): Module {
		const module = new Module(file);

		this.modules.set(file, module);

		return module;
	}

	public start(module: Module): void {
		this.enter(module.sourceFile, module.scope);
	}

	// The module's functions are declared and its imports and re-exports bound, then the files they're from that haven't
	// run are pushed above it, last first, so the first runs first.
	public link(sourceFile: ts.SourceFile, scope: Scope): void {
		const starting: Module[] = [];
		// (a package loads here, from the host, before the program's files this one imports run)
		const load = (specifier: ts.Expression): Module | object => {
			const { text } = specifier as ts.StringLiteral;

			if (!text.startsWith(".")) {
				if (this.load === undefined) {
					throw new Error(`Loading the package ${text} takes a host's load, and this run has none.`);
				}

				return this.load(text, sourceFile.fileName) as object;
			}

			const file = resolve(text, sourceFile.fileName);
			let imported = this.modules.get(file);

			if (imported === undefined) {
				imported = this.module(file);
				starting.push(imported);
			}

			return imported;
		};

		hoist(this, sourceFile.statements, scope);

		for (const statement of sourceFile.statements) {
			if (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
				bindImports(statement, load(statement.moduleSpecifier), scope, this);
			} else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
				const { exportClause, moduleSpecifier } = statement;

				if (moduleSpecifier === undefined || exportClause === undefined || !ts.isNamedExports(exportClause)) {
					throw notYet(statement);
				}

				const from = load(moduleSpecifier);

				bindNamed(exportClause.elements, from instanceof Module
					? from.scope
					: from, scope);
			}
		}

		for (const imported of starting.toReversed()) {
			this.start(imported);
		}
	}

	// The body's frame goes on the stack, in a scope holding the parameters. A parameter left undefined that has a default
	// gets it first, in order, from a frame above the body's.
	public call(callee: Closure, values: unknown[]): void {
		const { declaration } = callee;
		const scope = new Scope(callee.scope);
		const defaults: ts.ParameterDeclaration[] = [];

		declaration.parameters.forEach(function(parameter, index) {
			if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken !== undefined) {
				throw notYet(parameter);
			}

			scope.bindings.set(parameter.name.text, values[index]);

			if (parameter.initializer !== undefined && values[index] === undefined) {
				defaults.push(parameter);
			}
		});

		this.enter(declaration.body, scope);

		for (const parameter of defaults.toReversed()) {
			this.enter(parameter, scope);
		}
	}

	// A program function native code called, as `[1, 2].map(double)` calls `double`: it runs to its end here, its frames
	// above the native caller's, and what it returns is what the native call gets. What it throws leaves its frames.
	public nested(callee: Closure, values: unknown[]): unknown {
		const frames = this.frames.length;
		const stack = this.values.length;

		try {
			this.call(callee, values);

			while (this.frames.length > frames) {
				this.step();
			}

			return this.values.pop();
		} catch (error) {
			this.frames.length = frames;
			this.values.length = stack;

			throw error;
		}
	}

	public step(): void {
		const frame = this.frames.at(-1);
		const handler = HANDLERS.get(frame.node.kind);

		if (handler === undefined) {
			throw notYet(frame.node);
		}

		handler(this, frame);
	}
}

export function run(file: string, options: RunOptions = {}): Run {
	const machine = new Machine(options["globals"] ?? {}, options["load"]);
	const ran = () => Object.fromEntries([...machine.ran].map(([each, lines]) => [
		each,
		[...lines].toSorted((one, other) => one - other)
	]));

	try {
		machine.start(machine.module(file.replaceAll("\\", "/")));

		while (machine.frames.length > 0) {
			machine.step();
		}
	} catch (error) {
		return {
			"ran": ran(),
			"error": error
		};
	}

	return {
		"ran": ran()
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "tsval-"));
	const logged: unknown[][] = [];
	const console = {
		"log": (...values: unknown[]) => logged.push(values)
	};
	const at = (name: string) => path.join(folder, name).replaceAll("\\", "/");

	async function program(name: string, lines: string[]) {
		await fs.writeFile(at(name), lines.join("\n"));

		return at(name);
	}

	try {
		assert.deepEqual(run(await program("hello.ts", ["console.log(\"Hello from the editor.\");", "", "console.log(\"Goodbye.\");"]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("hello.ts")]: [0, 2]
			}
		});
		assert.deepEqual(logged, [
			["Hello from the editor."],
			["Goodbye."]
		]);

		// What ran before it threw still ran. (strict mode has no `with`, so it stays unbuilt)
		const { ran, error } = run(await program("with.ts", ["console.log(\"Hello from the editor.\");", "with (Math) { PI; }"]), {
			"globals": { "console": console }
		});

		assert.deepEqual(ran, {
			[at("with.ts")]: [0, 1]
		});
		assert.equal((error as Error).message, "WithStatement is not yet implemented.");

		// A module's declarations: a `const` binds what it's given, and only statements count as ran, as the editor's
		// coverage counts them, not a function or an interface.
		logged.length = 0;
		assert.deepEqual(run(await program("virtual-path.ts", [
			"const pattern = /^[a-z]+$/u;",
			"",
			"export function virtualUrl() {}",
			"",
			"interface VirtualPath {}",
			"console.log(pattern);"
		]), {
			"globals": { "console": console }
		}).ran, {
			[at("virtual-path.ts")]: [0, 5]
		});
		assert.deepEqual(logged, [
			[/^[a-z]+$/u]
		]);

		// Settings as workbench/workspace.ts makes them: `typeof` a name nothing declares, `&&` stopping at its left (so
		// `window.matchMedia` is never read), a conditional, and object and array literals.
		logged.length = 0;
		run(await program("workspace.ts", [
			"const prefersDark = typeof window !== \"undefined\" && window.matchMedia(\"(prefers-color-scheme: dark)\").matches;",
			"console.log(prefersDark, { \"workbench.colorTheme\": prefersDark ? \"Default Dark+\" : \"Default Light+\", \"editor.fontSize\": 12, \"files.exclude\": { \"**/node_modules\": true } }, [{ \"key\": \"ctrl+d\" }]);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			[
				false,
				{
					"workbench.colorTheme": "Default Light+",
					"editor.fontSize": 12,
					"files.exclude": { "**/node_modules": true }
				},
				[
					{ "key": "ctrl+d" }
				]
			]
		]);

		// A call is a frame on tsval's own stack, not a recursion in JavaScript's, so a program can call itself deeper than
		// JavaScript could.
		logged.length = 0;
		assert.deepEqual(run(await program("deep.ts", [
			"const down = (n: number): number => (n === 0 ? 0 : down(n - 1));",
			"",
			"console.log(down(100000));"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("deep.ts")]: [0, 2]
			}
		});
		assert.deepEqual(logged, [
			[0]
		]);

		// As shared/fs-boundaries.ts keeps its tallies once per page, on the program's own global object: the language's
		// built-ins are there, and what the run is given.
		logged.length = 0;
		const globals: Record<string, unknown> = { "console": console };

		assert.deepEqual(run(await program("boundaries.ts", [
			"const tallies = ((globalThis as Record<symbol, unknown>)[Symbol.for(\"editor.fs-boundaries\")] ??= new Map()) as Map<string, number>;",
			"const again = ((globalThis as Record<symbol, unknown>)[Symbol.for(\"editor.fs-boundaries\")] ??= new Map()) as Map<string, number>;",
			"",
			"console.log(tallies === again, tallies.size, 50_000, globalThis.Map === Map, Object.keys(globalThis));"
		]), {
			"globals": globals
		}), {
			"ran": {
				[at("boundaries.ts")]: [0, 1, 3]
			}
		});
		assert.deepEqual(logged, [
			[
				true,
				0,
				50_000,
				true,
				["console"]
			]
		]);
		assert.ok(globals[Symbol.for("editor.fs-boundaries") as unknown as string] instanceof Map);

		// As shared/hidden-timers.ts installs itself only where there's a Worker: a function with a block for its body, a
		// default for its parameter, and an `if` that returns early.
		logged.length = 0;
		assert.deepEqual(run(await program("timers.ts", [
			"function kind(realm: { \"Worker\"?: unknown } = globalThis): string {",
			"\tif (typeof window === \"undefined\" || realm.Worker === undefined) {",
			"\t\treturn \"none\";",
			"\t}",
			"",
			"\treturn \"worker\";",
			"}",
			"",
			"console.log(kind(), kind({ \"Worker\": 1 }));"
		]), {
			"globals": { "console": console, "window": {} }
		}), {
			"ran": {
				[at("timers.ts")]: [1, 2, 5, 8]
			}
		});
		assert.deepEqual(logged, [
			["none", "worker"]
		]);

		// As shared/workspace-changes.ts fills its table of mutations: `for…of` over entries, each taken apart.
		logged.length = 0;
		assert.deepEqual(run(await program("changes.ts", [
			"const MUTATIONS: Record<string, string> = {};",
			"",
			"for (const [method, type] of Object.entries({ \"mkdir\": \"added\", \"unlink\": \"deleted\" })) {",
			"\tMUTATIONS[method] = type;",
			"\tMUTATIONS[method + \"Sync\"] = type;",
			"}",
			"",
			"console.log(MUTATIONS);"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("changes.ts")]: [0, 2, 3, 4, 7]
			}
		});
		assert.deepEqual(logged, [
			[
				{
					"mkdir": "added",
					"mkdirSync": "added",
					"unlink": "deleted",
					"unlinkSync": "deleted"
				}
			]
		]);

		// As app/tools/host.ts declares the error a tool throws to ask: a class, extending one of the language's.
		logged.length = 0;
		assert.deepEqual(run(await program("host.ts", [
			"export class Ask extends Error {",
			"\tpublic readonly ask: string;",
			"}",
			"",
			"console.log(typeof Ask);"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("host.ts")]: [4]
			}
		});
		assert.deepEqual(logged, [
			["function"]
		]);

		// As packages/backlog/src/index.ts is only what its files export: a re-export is the other file's binding.
		logged.length = 0;
		await program("records.ts", ["export const nextId = (ids: number[]): number => ids.length + 1;"]);
		await program("backlog.ts", [
			"export { nextId } from \"./records\";",
			"export type { Feature } from \"./records\";"
		]);
		assert.deepEqual(run(await program("uses-backlog.ts", [
			"import { nextId } from \"./backlog\";",
			"",
			"console.log(nextId([1, 2]));"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("records.ts")]: [0],
				[at("uses-backlog.ts")]: [2]
			}
		});
		assert.deepEqual(logged, [
			[3]
		]);

		// A package is the host's to load, by its specifier and the file importing it: tsval binds what it exports.
		logged.length = 0;
		const asked: string[][] = [];
		const nodePath = await import("node:path");

		assert.deepEqual(run(await program("packages.ts", [
			"import path, { join } from \"node:path\";",
			"import * as tallies from \"tallies\";",
			"",
			"console.log(join(\"a\", \"b\"), path.basename(\"a/b.ts\"), tallies.size);"
		]), {
			"globals": { "console": console },
			"load": function(specifier, from) {
				asked.push([specifier, from]);

				return specifier === "node:path"
					? nodePath
					: { "size": 2 };
			}
		}), {
			"ran": {
				[at("packages.ts")]: [3]
			}
		});
		assert.deepEqual(logged, [
			[
				nodePath.join("a", "b"),
				"b.ts",
				2
			]
		]);
		assert.deepEqual(asked, [
			[
				"node:path",
				at("packages.ts")
			],
			[
				"tallies",
				at("packages.ts")
			]
		]);

		// As a file in the editor asks isEntry(import.meta) whether it was run: its import.meta says where it is.
		logged.length = 0;
		assert.deepEqual(run(await program("meta.ts", [
			"console.log(import.meta.url, import.meta.filename, import.meta.dirname, import.meta === import.meta);"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("meta.ts")]: [0]
			}
		});
		assert.deepEqual(logged, [
			[
				url.pathToFileURL(at("meta.ts")).href,
				at("meta.ts"),
				path.posix.dirname(at("meta.ts")),
				true
			]
		]);

		// As workbench/git-history.ts imports git-engine.ts whole: the namespace holds what it exports, and nothing else.
		logged.length = 0;
		await program("engine.ts", [
			"export const log = (): number => 2;",
			"export function head(): string { return \"main\"; }",
			"const hidden = 1;",
			"export interface Commit { \"sha\": string }"
		]);
		assert.deepEqual(run(await program("history.ts", [
			"import * as engine from \"./engine\";",
			"",
			"console.log(Object.keys(engine), engine.log(), engine.head(), engine[Symbol.toStringTag]);"
		]), {
			"globals": { "console": console }
		}).error, undefined);
		assert.deepEqual(logged, [
			[
				["head", "log"],
				2,
				"main",
				"Module"
			]
		]);

		// The program's functions are functions: the language's built-ins call them back, and a package could.
		logged.length = 0;
		assert.deepEqual(run(await program("callbacks.ts", [
			"function keep(name: string): boolean {",
			"\treturn name !== \"hidden\";",
			"}",
			"",
			"console.log([1, 2].map((n) => n + 1), [\"shown\", \"hidden\"].filter(keep), typeof keep, keep.name, keep.length);"
		]), {
			"globals": { "console": console }
		}), {
			"ran": {
				[at("callbacks.ts")]: [1, 4]
			}
		});
		assert.deepEqual(logged, [
			[
				[2, 3],
				["shown"],
				"function",
				"keep",
				1
			]
		]);

		// A file and what it imports, as shell/github-auth.ts imports shell/address.ts: the imported file runs first, its
		// arrow is called at load, and each file's lines are its own.
		logged.length = 0;
		await program("address.ts", [
			"export const PRODUCTION = { \"site\": \"https://editor.unusuallygood.dev\", \"app\": \"unusually-good-editor\" };",
			"",
			"export const isProduction = (): boolean => globalThis.location?.origin === PRODUCTION.site;"
		]);
		assert.deepEqual(run(await program("github-auth.ts", [
			"import { isProduction, PRODUCTION } from \"./address\";",
			"",
			"export type AuthProvider = typeof fetch;",
			"",
			`console.log(\`https://github.com/apps/\${isProduction() ? PRODUCTION.app : "unusually-good-editor-dev"}/installations/new\`);`
		]), {
			"globals": { "console": console }
		}).ran, {
			[at("address.ts")]: [0, 2],
			[at("github-auth.ts")]: [4]
		});
		assert.deepEqual(logged, [
			["https://github.com/apps/unusually-good-editor-dev/installations/new"]
		]);
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}
