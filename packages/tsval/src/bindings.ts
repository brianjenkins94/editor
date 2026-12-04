import type { Machine } from "./machine";
import ts from "typescript";

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

export function notYet(node: ts.Node): Error {
	return new Error(KIND_NAMES.get(node.kind) + " is not yet implemented.");
}

export class Scope {
	public readonly bindings = new Map<string, unknown>();
	public readonly parent: Scope | undefined;

	public constructor(parent?: Scope) {
		this.parent = parent;
	}
}

// What an import binds: the exporting module's own binding, or a package's export, read when it's used, so it's live.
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
export const CLOSURES = new WeakMap<object, Closure>();

export function closure(machine: Machine, declaration: ts.FunctionDeclaration | ts.ArrowFunction, scope: Scope): (...values: unknown[]) => unknown {
	function fn(...values: unknown[]): unknown {
		return machine.nested(CLOSURES.get(fn), values);
	}

	Object.defineProperty(fn, "name", { "value": declaration.name?.text ?? "" });
	Object.defineProperty(fn, "length", { "value": declaration.parameters.filter((parameter) => parameter.initializer === undefined && parameter.dotDotDotToken === undefined).length });
	CLOSURES.set(fn, new Closure(declaration, scope));

	return fn;
}

export function property(object: unknown, name: PropertyKey): unknown {
	if (object === undefined || object === null) {
		throw new TypeError(`Cannot read properties of ${object === null
			? "null"
			: "undefined"} (reading '${String(name)}')`);
	}

	return (object as Record<PropertyKey, unknown>)[name];
}

export function lexical(list: ts.VariableDeclarationList): void {
	if ((list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
		throw new Error("var is not yet implemented.");
	}
}

// What a declaration names: an identifier, or an array pattern taking what the value iterates, in order.
export function bind(name: ts.BindingName, value: unknown, scope: Scope): void {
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
export function hoist(machine: Machine, statements: ts.NodeArray<ts.Statement>, scope: Scope): void {
	for (const statement of statements) {
		if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
			scope.bindings.set(statement.name.text, closure(machine, statement, scope));
		}
	}
}
