import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

// What a stub throws. A program's catch doesn't take it, so a hit reaches the run's end, where it's seen and built.
export class NotYet extends Error {}

export function notYet(node: ts.Node): NotYet {
	return new NotYet(KIND_NAMES.get(node.kind) + " is not yet implemented.");
}

// What the program makes, and each call, is born in order (D-12): a write to what was born before a call began escapes it.
let births = 0;

export function birth(): number {
	births += 1;

	return births;
}

// What a `let`, `const` or class is bound to from its block's start until it's reached: reading or writing it before
// then is a ReferenceError, its dead zone, rather than the outer binding it shadows.
export const UNINITIALIZED = Symbol("uninitialized");

export class Scope {
	public readonly bindings = new Map<string, unknown>();
	// (what can't be assigned to: a `const`'s names, and `using`'s)
	public readonly constants = new Set<string>();
	public readonly parent: Scope | undefined;
	public readonly born = birth();

	public constructor(parent?: Scope) {
		this.parent = parent;
	}
}

// What an import binds: a binding in a scope, a program module's export, or a package's, read when it's used, so it's
// live. (a module is the source as a Module, which Machine.read tells from a package's object)
export class Imported {
	public readonly source: Scope | object;
	public readonly name: string;

	public constructor(source: Scope | object, name: string) {
		this.source = source;
		this.name = name;
	}
}

// A class of the program's own, with the class it extends, evaluated where it's declared.
export class Class {
	public readonly declaration: ts.ClassDeclaration;
	public readonly scope: Scope;
	public readonly base: unknown;

	public constructor(declaration: ts.ClassDeclaration, scope: Scope, base: unknown) {
		this.declaration = declaration;
		this.scope = scope;
		this.base = base;
	}
}

export class Closure {
	public readonly declaration: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
	public readonly scope: Scope;

	public constructor(declaration: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction, scope: Scope) {
		this.declaration = declaration;
		this.scope = scope;
	}
}

// The program's functions are real functions, so the language's built-ins and packages can call them: each is tied to
// its declaration and scope here. tsval calls one by pushing its frames; native code calls the function itself, which
// runs it to its end (Machine.nested).
export const CLOSURES = new WeakMap<object, Closure>();

export function isAsync(declaration: ts.SignatureDeclaration): boolean {
	return ts.getModifiers(declaration as ts.FunctionLikeDeclaration)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
}

export function closure(machine: Machine, declaration: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction, scope: Scope): (...values: unknown[]) => unknown {
	// (an async one runs as a task of its own, and gives its promise)
	function fn(...values: unknown[]): unknown {
		return isAsync(declaration)
			? machine.callAsync(CLOSURES.get(fn), values)
			: machine.nested(CLOSURES.get(fn), values);
	}

	Object.defineProperty(fn, "name", { "value": declaration.name?.text ?? "" });
	Object.defineProperty(fn, "length", { "value": declaration.parameters.filter((parameter) => parameter.initializer === undefined && parameter.dotDotDotToken === undefined).length });
	CLOSURES.set(fn, new Closure(declaration, scope));

	return machine.made(fn);
}

// A handler for a node that runs its one expression, then hands that value to `then`.
export function afterExpression(then: (machine: Machine, frame: Frame, value: unknown) => void): Handler {
	return function(machine, frame) {
		if (frame.phase === 0) {
			machine.enter((frame.node as ts.Node & { "expression": ts.Expression }).expression);
			frame.phase = 1;
		} else {
			then(machine, frame, machine.values.pop());
		}
	};
}

// What reading or setting a property of null or undefined throws, in V8's words.
export function nullish(object: null | undefined, name: PropertyKey, setting = false): TypeError {
	return new TypeError(`Cannot ${setting ? "set" : "read"} properties of ${String(object)} (${setting ? "setting" : "reading"} '${String(name)}')`);
}

export function property(object: unknown, name: PropertyKey): unknown {
	if (object === undefined || object === null) {
		throw nullish(object, name);
	}

	if (object instanceof Class) {
		throw new NotYet("A class's members are not yet implemented.");
	}

	return (object as Record<PropertyKey, unknown>)[name];
}

// How a declaration list binds: `let`, `const`, `using` or `await using`, or none of them for `var`.
export function scoping(list: ts.VariableDeclarationList): ts.NodeFlags {
	return list.flags & ts.NodeFlags.BlockScoped;
}

// A declaration list tsval binds: `let`, `const` and `using`.
export function lexical(list: ts.VariableDeclarationList): void {
	if (scoping(list) === ts.NodeFlags.None) {
		throw new NotYet("var is not yet implemented.");
	}

	if (scoping(list) === ts.NodeFlags.AwaitUsing) {
		throw new NotYet("await using is not yet implemented.");
	}
}

// A function declared in a module or a block can be called before its declaration is reached.
// A `declare` statement says what exists elsewhere, so it runs nothing and binds nothing, as TypeScript's emit drops it.
export function ambient(node: ts.Node): boolean {
	return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) === true;
}

// The names a declaration binds, a pattern's included.
export function bound(name: ts.BindingName): string[] {
	return ts.isIdentifier(name)
		? [name.text]
		: name.elements.flatMap((element) => (ts.isOmittedExpression(element)
				? []
				: bound(element.name)));
}

// A block's functions are bound at its start, and its `let`, `const` and classes too, but in their dead zone.
export function hoist(machine: Machine, statements: ts.NodeArray<ts.Statement>, scope: Scope): void {
	for (const statement of statements) {
		if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
			scope.bindings.set(statement.name.text, closure(machine, statement, scope));
		} else if (ts.isVariableStatement(statement) && !ambient(statement) && scoping(statement.declarationList) !== ts.NodeFlags.None) {
			for (const declaration of statement.declarationList.declarations) {
				for (const name of bound(declaration.name)) {
					scope.bindings.set(name, UNINITIALIZED);
				}
			}
		} else if (ts.isClassDeclaration(statement) && !ambient(statement) && statement.name !== undefined) {
			scope.bindings.set(statement.name.text, UNINITIALIZED);
		}
	}
}
