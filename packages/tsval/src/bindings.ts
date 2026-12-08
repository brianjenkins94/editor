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

export type Constructor = new (...values: unknown[]) => unknown;

// What `this` is in a call: an arrow's is its scope's. A constructor's also has the class it constructs (`home`) and what
// `new` was called on, which `super(...)` passes on to the class it extends; a derived class's is UNINITIALIZED until
// `super(...)` gives it one.
export interface Receiver { "this": unknown; "home"?: Constructor; "newTarget"?: Constructor }

export class Scope {
	public readonly bindings = new Map<string, unknown>();
	// (what can't be assigned to: a `const`'s names, and `using`'s)
	public readonly constants = new Set<string>();
	public readonly parent: Scope | undefined;
	public readonly receiver: Receiver | undefined;
	public readonly born = birth();

	public constructor(parent?: Scope, receiver?: Receiver) {
		this.parent = parent;
		this.receiver = receiver;
	}
}

// The `this` a scope sees: its own call's, or, in an arrow or a block, the nearest around it. None at a module's top level.
export function receiverOf(scope: Scope): Receiver | undefined {
	for (let each = scope; each !== undefined; each = each.parent) {
		if (each.receiver !== undefined) {
			return each.receiver;
		}
	}

	return undefined;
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

// What the program can call: a function, an arrow, and a class's methods, accessors and constructor.
export type Callable = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration;

export class Closure {
	public readonly declaration: Callable;
	public readonly scope: Scope;

	public constructor(declaration: Callable, scope: Scope) {
		this.declaration = declaration;
		this.scope = scope;
	}
}

// A class of the program's own, from where it's declared: what it extends (`heritage` says whether it does), its
// constructor, none for the implicit one, and its fields.
export class Class {
	public readonly declaration: ts.ClassLikeDeclaration;
	public readonly scope: Scope;
	public readonly heritage: ts.HeritageClause | undefined;
	public readonly base: unknown;
	public readonly body: Closure | undefined;
	public readonly fields: ts.PropertyDeclaration[];

	public constructor(declaration: ts.ClassLikeDeclaration, scope: Scope, base: unknown, body: Closure | undefined, fields: ts.PropertyDeclaration[]) {
		this.declaration = declaration;
		this.scope = scope;
		this.heritage = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
		this.base = base;
		this.body = body;
		this.fields = fields;
	}
}

// The program's functions are real functions, so the language's built-ins and packages can call them: each is tied to
// its declaration and scope here. tsval calls one by pushing its frames; native code calls the function itself, which
// runs it to its end (Machine.nested).
export const CLOSURES = new WeakMap<object, Closure>();

// The program's classes are real constructors too, so a package can construct one and `instanceof` is the language's.
export const CLASSES = new WeakMap<object, Class>();

export function isAsync(declaration: ts.SignatureDeclaration): boolean {
	return ts.getModifiers(declaration as ts.FunctionLikeDeclaration)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
}

// How many arguments a function or class says it takes: its parameters, but for those with a default or a rest.
export function arity(declaration: ts.SignatureDeclaration | undefined): number {
	return declaration?.parameters.filter((parameter) => parameter.initializer === undefined && parameter.dotDotDotToken === undefined).length ?? 0;
}

// A function's name, as the language gives it: an accessor's says which it is.
function nameOf(declaration: Callable): string {
	const { name } = declaration;
	const text = name === undefined || ts.isComputedPropertyName(name)
		? ""
		: name.text;

	if (ts.isGetAccessorDeclaration(declaration)) {
		return "get " + text;
	}

	return ts.isSetAccessorDeclaration(declaration)
		? "set " + text
		: text;
}

export function closure(machine: Machine, declaration: Callable, scope: Scope): (...values: unknown[]) => unknown {
	// (an async one runs as a task of its own, and gives its promise; what it's called on is its `this`)
	function fn(this: unknown, ...values: unknown[]): unknown {
		const receiver = { "this": this };

		if (isAsync(declaration)) {
			return machine.callAsync(CLOSURES.get(fn), values, receiver);
		}

		return machine.nested(function() {
			machine.call(CLOSURES.get(fn), values, receiver);
		});
	}

	const name = nameOf(declaration);
	const length = arity(declaration);

	Object.defineProperty(fn, "name", { "value": name });
	Object.defineProperty(fn, "length", { "value": length });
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
		throw nullish(object as null | undefined, name);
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
export function hoist(machine: Machine, statements: readonly ts.Statement[], scope: Scope): void {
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
