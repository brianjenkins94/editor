import type { Fork } from "./fork";
import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { generator, generatorFunction } from "./generators";

// (read off TypeScript once: its exports are in dictionary mode, so each read is a lookup)
const { isClassDeclaration, isClassLike, isComputedPropertyName, isEnumDeclaration, isFunctionDeclaration, isFunctionLike, isGetAccessorDeclaration, isIdentifier, isOmittedExpression, isSetAccessorDeclaration, isVariableDeclarationList, isVariableStatement } = ts;
const { "BlockScoped": BLOCK_SCOPED, "None": NONE, "AwaitUsing": AWAIT_USING } = ts.NodeFlags;

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

// What a stub throws. A program's catch doesn't take it, so a hit reaches the run's end, where it's seen and built.
export class NotYet extends Error {}

// What a host throws to end the program where it is, as Node's process.exit ends it: no catch or finally of the
// program's takes it, and nothing of the program's runs after it (Machine.halt).
export class Halt extends Error {}

// What steps back: thrown as a statement starts, out to where the machine's work began, where its fork is put back
// (D-8). Nothing of the program's takes it.
export class Rewind extends Error {
	public readonly fork: Fork;

	public constructor(fork: Fork) {
		super("Stepping back.");
		this.fork = fork;
	}
}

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

// WORKAROUND: what tsval keeps of each function and object the program makes is a private field on it, not a WeakMap's
// entry: a WeakMap's set costs ten times what the field does, and one is made for each function, object and array.
// Stamp's constructor returns what it's given, so a class extending it puts its fields on that, where the program sees
// them no more than it sees a WeakMap. (one that can't take a field, as a frozen object won't if the language comes to
// forbid it, is kept in a WeakMap after all)
class Stamp {
	public constructor(object: object) {
		// eslint-disable-next-line no-constructor-return -- returning what it's given is how its fields go on that
		return object;
	}
}

interface Marks<Value> { "get": (value: unknown) => Value | undefined; "has": (value: unknown) => boolean; "set": (object: object, value: Value) => void }

export function marks<Value>(): Marks<Value> {
	const unmarked = new WeakMap<object, Value>();

	return class Marked extends Stamp {
		#value: Value;

		public constructor(object: object, value: Value) {
			super(object);
			this.#value = value;
		}

		public static get(value: unknown): Value | undefined {
			if ((typeof value !== "object" || value === null) && typeof value !== "function") {
				return undefined;
			}

			return #value in value
				? value.#value
				: unmarked.get(value);
		}

		public static has(value: unknown): boolean {
			return Marked.get(value) !== undefined;
		}

		public static set(object: object, value: Value): void {
			if (#value in object) {
				object.#value = value;

				return;
			}

			try {
				Reflect.construct(Marked, [object, value]);
			} catch {
				unmarked.set(object, value);
			}
		}
	};
}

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
	// (whether it reads its `arguments`, worked out as it's first called)
	public arguments: boolean | undefined;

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
export const CLOSURES = marks<Closure>();

// The program's classes are real constructors too, so a package can construct one and `instanceof` is the language's.
export const CLASSES = new WeakMap<object, Class>();

// A function or class of the program's, as a string, is its source, as Node's is, not tsval's function that runs it: a
// page's evaluate sends a function so (playwright's engine.test.ts).
// WARN: a TypeScript file's keeps its types, where Node's strip-types has spaces.
const hostToString = Object.getOwnPropertyDescriptor(Function.prototype, "toString").value as (this: unknown) => string;

function toString(this: unknown): string {
	const declaration = typeof this === "function"
		? CLOSURES.get(this)?.declaration ?? CLASSES.get(this)?.declaration
		: undefined;

	return declaration === undefined
		? Reflect.apply(hostToString, this, [])
		: declaration.getText();
}

// eslint-disable-next-line no-extend-native -- the language's own toString, which code given a program's function calls
Object.defineProperty(Function.prototype, "toString", {
	"value": toString,
	"writable": true,
	"enumerable": false,
	"configurable": true
});

export function isGenerator(declaration: ts.SignatureDeclaration): boolean {
	return (declaration as ts.FunctionLikeDeclarationBase).asteriskToken !== undefined;
}

export function isAsync(declaration: ts.SignatureDeclaration): boolean {
	return ts.getModifiers(declaration as ts.FunctionLikeDeclaration)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
}

// How many of a function's parameters come before its arguments: a first one named `this` is TypeScript's, saying what
// `this` is, and takes no argument, as `function fn(this: unknown, ...values: unknown[])` takes all of them in `values`.
export function thisParameter(declaration: ts.SignatureDeclaration): number {
	const [first] = declaration.parameters;

	return first !== undefined && isIdentifier(first.name) && first.name.text === "this"
		? 1
		: 0;
}

// How many arguments a function or class says it takes: its parameters, but for those with a default or a rest.
export function arity(declaration: ts.SignatureDeclaration | undefined): number {
	return declaration === undefined
		? 0
		: declaration.parameters.slice(thisParameter(declaration)).filter((parameter) => parameter.initializer === undefined && parameter.dotDotDotToken === undefined).length;
}

// (the assignments that name an anonymous function on its right, as `=`'s does)
const NAMING = new Set([
	ts.SyntaxKind.EqualsToken,
	ts.SyntaxKind.BarBarEqualsToken,
	ts.SyntaxKind.AmpersandAmpersandEqualsToken,
	ts.SyntaxKind.QuestionQuestionEqualsToken
]);

// An expression as what's around it sees it: through parentheses and type assertions, which change nothing it's named.
function outermost(node: ts.Expression): ts.Expression {
	const { parent } = node;

	return ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isTypeAssertionExpression(parent) || ts.isNonNullExpression(parent)
		? outermost(parent)
		: node;
}

// What an anonymous function is named for where it's put: the variable, property, field, parameter or name it's assigned
// to, as `const join = () => …` and `{ "join": () => … }` are `join`. A computed key is the language's to name at
// runtime, and named nothing here.
export function namedFor(declaration: ts.Expression): string {
	const node = outermost(declaration);
	const { parent } = node;

	if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.initializer === node) {
		const { name } = parent;

		return isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
			? name.text
			: "";
	}

	if (ts.isBinaryExpression(parent) && parent.right === node && NAMING.has(parent.operatorToken.kind) && isIdentifier(parent.left)) {
		return parent.left.text;
	}

	return ts.isExportAssignment(parent)
		? "default"
		: "";
}

const NAMED = new WeakMap<Callable, string>();

// A function's name, as the language gives it: an accessor's says which it is, and an anonymous one's is where it's put.
function nameOf(declaration: Callable): string {
	const { name } = declaration;

	if (name === undefined && (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration))) {
		let named = NAMED.get(declaration);

		if (named === undefined) {
			named = namedFor(declaration);
			NAMED.set(declaration, named);
		}

		return named;
	}

	const text = name === undefined || isComputedPropertyName(name)
		? ""
		: name.text;

	if (isGetAccessorDeclaration(declaration)) {
		return "get " + text;
	}

	return isSetAccessorDeclaration(declaration)
		? "set " + text
		: text;
}

export function closure(machine: Machine, declaration: Callable, scope: Scope): (...values: unknown[]) => unknown {
	// (a generator gives its generator, and an async one its promise; what it's called on is its `this`, and what `new`
	// constructed, its `new.target`)
	function fn(this: unknown, ...values: unknown[]): unknown {
		const receiver: Receiver = { "this": this, "newTarget": new.target as unknown as Constructor | undefined };

		if (isGenerator(declaration)) {
			return generator(machine, fn, CLOSURES.get(fn), values, receiver, isAsync(declaration));
		}

		return machine.nested(function() {
			if (isAsync(declaration)) {
				machine.callAsync(CLOSURES.get(fn), values, receiver);
			} else {
				machine.call(CLOSURES.get(fn), values, receiver);
			}
		});
	}

	const name = nameOf(declaration);
	const length = arity(declaration);

	Object.defineProperty(fn, "name", { "value": name });
	Object.defineProperty(fn, "length", { "value": length });
	CLOSURES.set(fn, new Closure(declaration, scope));

	if (isGenerator(declaration)) {
		generatorFunction(fn, isAsync(declaration));
	}

	return machine.made(fn);
}

// A computed name's function is called what the key it gave is, `[Symbol.iterator]` for a symbol's.
export function keyed(fn: object, key: PropertyKey): void {
	const { value } = Object.getOwnPropertyDescriptor(fn, "name") as { "value": string };

	Object.defineProperty(fn, "name", {
		"value": value + (typeof key === "symbol"
			? key.description === undefined
				? ""
				: `[${key.description}]`
			: String(key))
	});
}

// What a computed name's value is as a key: a symbol stays one, and anything else is its string.
export function keyFrom(value: unknown): PropertyKey {
	return typeof value === "symbol"
		? value
		: String(value);
}

// A handler for a node that runs its one expression, then hands that value to `then`.
export function afterExpression(then: (machine: Machine, frame: Frame, value: unknown) => void): Handler {
	return function(machine, frame) {
		if (frame.phase === 0) {
			machine.evaluate((frame.node as ts.Node & { "expression": ts.Expression }).expression);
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
	return list.flags & BLOCK_SCOPED;
}

// A declaration list tsval binds: all but `await using`.
export function bindable(list: ts.VariableDeclarationList): void {
	if (scoping(list) === AWAIT_USING) {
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
	return isIdentifier(name)
		? [name.text]
		: name.elements.flatMap((element) => (isOmittedExpression(element)
				? []
				: bound(element.name)));
}

// (the names `var`s bind, noted as they're hoisted, so a declaration of any other is told apart at once)
const VAR_NAMES = new WeakSet<ts.Node>();

// Whether a name a declaration binds is a `var`'s, which its function has had since it was called.
export function isVar(name: ts.Identifier): boolean {
	return VAR_NAMES.has(name);
}

function noteVars(name: ts.BindingName): void {
	if (isIdentifier(name)) {
		VAR_NAMES.add(name);

		return;
	}

	for (const element of name.elements) {
		if (!isOmittedExpression(element)) {
			noteVars(element.name);
		}
	}
}

const VARS = new WeakMap<ts.Node, string[]>();

// A function's `var`s, or a module's, wherever in it they're declared, are bound at its start, undefined until they're
// assigned, but for one its parameters or functions have named.
export function hoistVars(body: ts.Node, scope: Scope): void {
	let names = VARS.get(body);

	if (names === undefined) {
		const found: string[] = [];

		ts.forEachChild(body, function visit(node) {
			if (isFunctionLike(node) || isClassLike(node) || (isVariableStatement(node) && ambient(node))) {
				return;
			}

			if (isVariableDeclarationList(node) && scoping(node) === NONE) {
				for (const { name } of node.declarations) {
					found.push(...bound(name));
					noteVars(name);
				}
			}

			ts.forEachChild(node, visit);
		});
		names = found;
		VARS.set(body, names);
	}

	for (const name of names) {
		if (!scope.bindings.has(name)) {
			scope.bindings.set(name, undefined);
		}
	}
}

// Whether a function reads its call's `arguments`, itself or in an arrow, which has its function's.
export function readsArguments({ parameters, body }: Callable): boolean {
	const visit = (node: ts.Node): boolean => (isIdentifier(node)
		? node.text === "arguments"
		: (!isFunctionLike(node) || ts.isArrowFunction(node)) && ts.forEachChild(node, visit) === true);

	return [...parameters, body].some((node) => node.getSourceFile().text.slice(node.pos, node.end).includes("arguments") && visit(node));
}

// What a list of statements binds at its start, in order: a function declared in it, or a name in its dead zone. Worked
// out once per list, as a block's is asked each time it runs.
const HOISTED = new WeakMap<readonly ts.Statement[], (ts.FunctionDeclaration | string)[]>();

function hoisted(statements: readonly ts.Statement[]): (ts.FunctionDeclaration | string)[] {
	let plan = HOISTED.get(statements);

	if (plan !== undefined) {
		return plan;
	}

	plan = [];

	for (const statement of statements) {
		if (isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
			plan.push(statement);
		} else if (isVariableStatement(statement) && !ambient(statement) && scoping(statement.declarationList) !== NONE) {
			for (const declaration of statement.declarationList.declarations) {
				plan.push(...bound(declaration.name));
			}
		} else if ((isClassDeclaration(statement) || isEnumDeclaration(statement)) && !ambient(statement) && statement.name !== undefined) {
			plan.push(statement.name.text);
		}
	}

	HOISTED.set(statements, plan);

	return plan;
}

// Whether a block binds anything: one that doesn't needs no scope of its own.
export function binds(statements: readonly ts.Statement[]): boolean {
	return hoisted(statements).length > 0;
}

// A block's functions are bound at its start, and its `let`, `const` and classes too, but in their dead zone.
export function hoist(machine: Machine, statements: readonly ts.Statement[], scope: Scope): void {
	for (const each of hoisted(statements)) {
		if (typeof each === "string") {
			scope.bindings.set(each, UNINITIALIZED);
		} else {
			scope.bindings.set(each.name.text, closure(machine, each, scope));
		}
	}
}
