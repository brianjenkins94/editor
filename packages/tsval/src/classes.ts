import type { Constructor, Receiver } from "./bindings";
import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { ambient, arity, Class, CLASSES, Closure, closure, hoistVars, keyed, keyFrom, namedFor, NotYet, notYet, nullish, receiverOf, Scope, UNINITIALIZED } from "./bindings";
import { called, calling } from "./purity";

// A `super(...)` under way, on its frame: the constructor's `this` it gives, and, where the base is a class of the
// program's, what the base's construction is giving.
interface Supering { "receiver": Receiver; "inner"?: Receiver }

function has(node: ts.Node, kind: ts.SyntaxKind): boolean {
	return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

// What reading a derived class's `this` before `super(...)` has given it throws, in V8's words.
function beforeSuper(): ReferenceError {
	return new ReferenceError("Must call super constructor in derived class before accessing 'this' or returning from derived constructor");
}

// A class's private #name, from one evaluation of its declaration: what each object it's on has under it, and, for a
// method or an accessor, its functions, which each object the class constructs has from the start, or, for a static one,
// the class.
export class PrivateName {
	public readonly name: string;
	public readonly values = new WeakMap<object, unknown>();
	public method?: unknown;
	public accessor?: { "get"?: () => unknown; "set"?: (value: unknown) => void };
	public static = false;

	public constructor(name: string) {
		this.name = name;
	}
}

// A class's own scope, from one evaluation of its declaration: the class, which `super.name` in it needs, the #names
// it declares, and the keys its computed names gave.
interface Own { "declaration": ts.ClassLikeDeclaration; "made": object; "privates": Map<string, PrivateName>; "keys": Map<ts.ClassElement, PropertyKey> }

const OWN = new WeakMap<Scope, Own>();

// Whether `super` is read in it, as `super.name`, rather than called.
function readsSuper(node: ts.Node): boolean {
	return ts.forEachChild(node, (child) => (child.kind === ts.SyntaxKind.SuperKeyword && !ts.isCallExpression(node)) || readsSuper(child)) === true;
}

// The members whose names are computed, `[Symbol.asyncIterator]() {…}`, which the class's definition evaluates, in order.
function computed(declaration: ts.ClassLikeDeclaration): ts.ClassElement[] {
	return declaration.members.filter((member) => !inert(member) && member.name !== undefined && ts.isComputedPropertyName(member.name));
}

// The scope a class's members are in: where it's declared, or, where it declares #names, reads `super` or computes a
// name, a scope of its own that has what they need.
function classScope(declaration: ts.ClassLikeDeclaration, scope: Scope, made: object, keys: Map<ts.ClassElement, PropertyKey>): Scope {
	const names = declaration.members.flatMap((member) => (member.name !== undefined && ts.isPrivateIdentifier(member.name)
		? [member.name.text]
		: []));

	if (names.length === 0 && keys.size === 0 && !declaration.members.some(readsSuper)) {
		return scope;
	}

	const inner = new Scope(scope);

	OWN.set(inner, {
		"declaration": declaration,
		"made": made,
		"privates": new Map(names.map((name) => [
			name,
			new PrivateName(name)
		])),
		"keys": keys
	});

	return inner;
}

// What a #name means where it's used: the one the nearest class around it declares.
export function privateName(scope: Scope, identifier: ts.PrivateIdentifier): PrivateName {
	for (let each = scope; each !== undefined; each = each.parent) {
		const name = OWN.get(each)?.privates.get(identifier.text);

		if (name !== undefined) {
			return name;
		}
	}

	throw new SyntaxError(`Private field '${identifier.text}' must be declared in an enclosing class`);
}

export function readPrivate(name: PrivateName, object: unknown): unknown {
	if (object === undefined || object === null) {
		throw nullish(object as null | undefined, name.name);
	}

	if (!name.values.has(object as object)) {
		throw new TypeError(`Cannot read private member ${name.name} from an object whose class did not declare it`);
	}

	if (name.accessor === undefined) {
		return name.values.get(object as object);
	}

	if (name.accessor.get === undefined) {
		throw new TypeError(`'${name.name}' was defined without a getter`);
	}

	return Reflect.apply(name.accessor.get, object, []);
}

export function writePrivate(machine: Machine, name: PrivateName, object: unknown, value: unknown): void {
	if (object === undefined || object === null) {
		throw nullish(object as null | undefined, name.name, true);
	}

	if (!name.values.has(object as object)) {
		throw new TypeError(`Cannot write private member ${name.name} to an object whose class did not declare it`);
	}

	if (name.method !== undefined) {
		throw new TypeError(`Private method '${name.name}' is not writable`);
	}

	if (name.accessor !== undefined) {
		if (name.accessor.set === undefined) {
			throw new TypeError(`'${name.name}' was defined without a setter`);
		}

		Reflect.apply(name.accessor.set, object, [value]);

		return;
	}

	machine.wrote(machine.bornOf(object), name.name);
	name.values.set(object as object, value);
}

// The key a member is put under: a #name's is its text, and a computed name's what it gave when the class was defined.
function keyOf(member: ts.ClassElement, scope: Scope): PropertyKey {
	const { name } = member;

	if (!ts.isComputedPropertyName(name)) {
		return name.text;
	}

	for (let each = scope; each !== undefined; each = each.parent) {
		const own = OWN.get(each);

		if (own?.declaration === member.parent) {
			return own.keys.get(member);
		}
	}

	throw new Error("Unable to find the class a computed name is in.");
}

// What a class can have that tsval doesn't build yet.
function unbuilt(member: ts.ClassElement): void {
	if (ts.canHaveDecorators(member) && ts.getDecorators(member) !== undefined) {
		throw new NotYet("Decorators are not yet implemented.");
	}

	if (has(member, ts.SyntaxKind.AccessorKeyword)) {
		throw new NotYet("A class's auto-accessors are not yet implemented.");
	}
}

// What puts nothing: an overload, an index signature, a `declare` or `abstract` member, which are only types, and a
// stray semicolon.
function inert(member: ts.ClassElement): boolean {
	const overload = (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isConstructorDeclaration(member)) && member.body === undefined;

	return overload || ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member) || ambient(member) || has(member, ts.SyntaxKind.AbstractKeyword);
}

// A member's function, called what its computed name gave where it has one.
function method(machine: Machine, member: ts.MethodDeclaration | ts.AccessorDeclaration, scope: Scope): object {
	const fn = closure(machine, member, scope);

	if (ts.isComputedPropertyName(member.name)) {
		keyed(fn, keyOf(member, scope));
	}

	return fn;
}

// What a class's members put on its prototype, or on the class itself where they're static: its methods and accessors,
// which aren't enumerable, as the language's aren't. Its constructor and fields are kept for `new`.
function members(machine: Machine, declaration: ts.ClassLikeDeclaration, scope: Scope, prototype: object, made: object) {
	let body: Closure | undefined;
	const fields: ts.PropertyDeclaration[] = [];

	declaration.members.forEach(unbuilt);

	// (its static blocks run with its static fields)
	for (const member of declaration.members.filter((each) => !inert(each) && !ts.isClassStaticBlockDeclaration(each))) {
		const on = has(member, ts.SyntaxKind.StaticKeyword)
			? made
			: prototype;

		if (ts.isConstructorDeclaration(member)) {
			body = new Closure(member, scope);
		} else if (ts.isPropertyDeclaration(member)) {
			keyOf(member, scope);

			if (!has(member, ts.SyntaxKind.StaticKeyword)) {
				fields.push(member);
			}
		} else if (!ts.isMethodDeclaration(member) && !ts.isGetAccessorDeclaration(member) && !ts.isSetAccessorDeclaration(member)) {
			throw notYet(member);
		} else if (ts.isPrivateIdentifier(member.name)) {
			const name = privateName(scope, member.name);
			const fn = closure(machine, member, scope);

			name.static = on === made;

			if (ts.isMethodDeclaration(member)) {
				name.method = fn;
			} else {
				name.accessor = {
					...name.accessor,
					[ts.isGetAccessorDeclaration(member)
						? "get"
						: "set"]: fn
				};
			}
		} else if (ts.isMethodDeclaration(member)) {
			Object.defineProperty(on, keyOf(member, scope), {
				"value": method(machine, member, scope),
				"writable": true,
				"enumerable": false,
				"configurable": true
			});
		} else {
			// (a getter and a setter of one name make one property)
			Object.defineProperty(on, keyOf(member, scope), {
				[ts.isGetAccessorDeclaration(member)
					? "get"
					: "set"]: method(machine, member, scope),
				"enumerable": false,
				"configurable": true
			});
		}
	}

	return { "body": body, "fields": fields };
}

// A class of the program's, as the real constructor it's bound to: `new` on it from native code constructs it to its
// end (Machine.nested), and its prototype inherits from its base's, as its statics would from its base.
function classOf(machine: Machine, declaration: ts.ClassLikeDeclaration, scope: Scope, base: unknown, keys: Map<ts.ClassElement, PropertyKey>): Constructor {
	const name = classNameOf(declaration);
	const heritage = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);

	if (heritage !== undefined && base !== null && typeof base === "object") {
		throw new TypeError("Class extends value #<Object> is not a constructor or null");
	}

	if (heritage !== undefined && base !== null && typeof base !== "function") {
		const primitive = base as bigint | boolean | number | string | symbol | undefined;

		throw new TypeError(`Class extends value ${String(primitive)} is not a constructor or null`);
	}

	if (ts.canHaveDecorators(declaration) && ts.getDecorators(declaration) !== undefined) {
		throw new NotYet("Decorators are not yet implemented.");
	}

	const prototype = Object.create(heritage === undefined
		? Object.prototype
		: (base as { "prototype": object | null } | null)?.prototype ?? null) as object;

	function made(...values: unknown[]): unknown {
		const target = new.target as unknown as Constructor | undefined;

		if (target === undefined) {
			throw new TypeError(`Class constructor ${name} cannot be invoked without 'new'`);
		}

		let receiver: Receiver;
		const returned = machine.nested(function() {
			receiver = construct(machine, made as unknown as Constructor, values, target);
		});

		return constructed(receiver, returned);
	}

	const inner = classScope(declaration, scope, made, keys);

	Object.defineProperty(prototype, "constructor", {
		"value": made,
		"writable": true,
		"enumerable": false,
		"configurable": true
	});

	// (named before its members are put on it, which one called `name` replaces)
	Object.defineProperty(made, "name", { "value": name });

	const { body, fields } = members(machine, declaration, inner, prototype, made);
	const length = arity(body?.declaration);

	Object.defineProperty(made, "prototype", { "value": prototype, "writable": false });
	Object.defineProperty(made, "length", { "value": length });

	if (heritage !== undefined) {
		Object.setPrototypeOf(made, base as Constructor | null ?? Function.prototype);
	}

	CLASSES.set(made, new Class(declaration, inner, base, body, fields));

	return machine.made(made as unknown as Constructor);
}

// A class's private methods, then its fields, put on `this` in order, the fields each from a frame of its own: they go
// above what's on the stack, so they're put before what's under them runs.
function initialize(machine: Machine, klass: Class, receiver: Receiver): void {
	const scope = new Scope(klass.scope, receiver);

	putPrivate(klass, receiver.this as object, false);

	for (const field of klass.fields.toReversed()) {
		machine.enter(field, scope);
	}
}

// (the private methods and accessors an object of the class has, or, the static ones, the class)
function putPrivate(klass: Class, object: object, statics: boolean): void {
	for (const name of OWN.get(klass.scope)?.privates.values() ?? []) {
		if (name.static === statics && (name.method !== undefined || name.accessor !== undefined)) {
			name.values.set(object, name.method);
		}
	}
}

// `constructor(private readonly name: string)`: a parameter with a modifier is a field too, put on `this` as the
// constructor's body starts, or once its `super(...)` has given it one.
export function parameterProperties(machine: Machine, declaration: ts.SignatureDeclaration, scope: Scope): void {
	for (const parameter of declaration.parameters) {
		if (ts.isParameterPropertyDeclaration(parameter, declaration)) {
			const { text } = parameter.name;

			(receiverOf(scope).this as Record<string, unknown>)[text] = machine.lookup(text, scope);
			machine.origins?.parameterProperty(receiverOf(scope).this, scope, text);
		}
	}
}

// A class's static fields, put on it in order once it's declared, as its instance fields are on `this`, which in theirs
// is the class, and its static blocks run among them.
function statics(machine: Machine, made: Constructor): void {
	const klass = CLASSES.get(made);
	const scope = new Scope(klass.scope, { "this": made });
	const fields = klass.declaration.members.filter((member) => ts.isClassStaticBlockDeclaration(member) || (ts.isPropertyDeclaration(member) && has(member, ts.SyntaxKind.StaticKeyword) && !inert(member)));

	putPrivate(klass, made, true);

	for (const field of fields.toReversed()) {
		machine.enter(field, scope);
	}
}

// `new` on a class of the program's, `home`, for `newTarget`: its frames go on the stack, and once they've run, they've
// left one value, what its constructor returned, which `constructed` makes `new`'s. A base class makes `this` from
// `newTarget` and puts its fields on it before its constructor's parameters are bound, as the language does. A derived
// class's `this` is what `super(...)` gives it, and with no constructor of its own, it passes `super(...)` what it was given.
export function construct(machine: Machine, home: Constructor, values: unknown[], newTarget: Constructor): Receiver {
	const klass = CLASSES.get(home);
	const receiver: Receiver = { "this": UNINITIALIZED, "home": home, "newTarget": newTarget };

	if (klass.body !== undefined) {
		machine.call(klass.body, values, receiver);
	} else if (klass.heritage === undefined) {
		machine.values.push(undefined);
	} else {
		machine.enter(klass.heritage, new Scope(klass.scope, receiver), values);
	}

	// (made after its constructor's call began, so what the constructor writes to it doesn't make the call impure)
	if (klass.heritage === undefined) {
		receiver.this = machine.made(Object.create(newTarget.prototype as object | null));
		initialize(machine, klass, receiver);
	}

	return receiver;
}

// What `new` gives once a constructor has returned: an object it returned, or its `this`.
export function constructed(receiver: Receiver, returned: unknown): unknown {
	if ((typeof returned === "object" && returned !== null) || typeof returned === "function") {
		return returned;
	}

	if (receiver.this === UNINITIALIZED) {
		throw beforeSuper();
	}

	return receiver.this;
}

// `super(...values)`, as its frame reaches it: a base of the program's has its frames pushed, and a host's constructs
// at once, for what `new` was called on, so a class can extend one of the language's, as Error.
export function supering(machine: Machine, frame: Frame, values: unknown[]): void {
	const receiver = receiverOf(frame.scope);

	if (receiver?.home === undefined) {
		throw new SyntaxError("'super' keyword unexpected here");
	}

	const { base } = CLASSES.get(receiver.home);

	if (CLASSES.has(base as object)) {
		frame.value = {
			"receiver": receiver,
			"inner": construct(machine, base as Constructor, values, receiver.newTarget)
		} satisfies Supering;

		return;
	}

	calling(machine, base, undefined, values, true);
	machine.values.push(called(machine, base, Reflect.construct(base as Constructor, values, receiver.newTarget), true));
	frame.value = { "receiver": receiver } satisfies Supering;
}

// `super(...)` once its base has constructed: what it gave is `this`, and the class's fields are put on it.
export function initialized(machine: Machine, frame: Frame): unknown {
	const { receiver, inner } = frame.value as Supering;
	const returned = machine.values.pop();
	const instance = inner === undefined
		? returned
		: constructed(inner, returned);

	if (receiver.this !== UNINITIALIZED) {
		throw new ReferenceError("Super constructor may only be called once");
	}

	receiver.this = instance;

	const klass = CLASSES.get(receiver.home);

	if (klass.body !== undefined) {
		parameterProperties(machine, klass.body.declaration, frame.scope);
	}

	initialize(machine, klass, receiver);

	return instance;
}

// What `super` is in `super.name`: where the name is looked up, what the member it's in is on (its home) inherits from,
// and the `this` a read or a call of it has.
export class Super {
	public readonly base: object | null;
	public readonly receiver: unknown;

	public constructor(base: object | null, receiver: unknown) {
		this.base = base;
		this.receiver = receiver;
	}
}

export function readSuper(object: Super, key: PropertyKey): unknown {
	return Reflect.get(object.base, key, object.receiver);
}

// The object a literal's method is on, by the scope a method of one that reads `super` is made in.
const HOMES = new WeakMap<Scope, object>();

// The scope an object literal's method is made in: the literal's, or, where it reads `super`, one of its own that has the
// object.
export function methodScope(method: ts.Node, object: object, scope: Scope): Scope {
	if (!readsSuper(method)) {
		return scope;
	}

	const inner = new Scope(scope);

	HOMES.set(inner, object);

	return inner;
}

// The member `super` is read in, a class's or an object literal's, through the arrows around it, which have their member's.
function memberOf(node: ts.Node): ts.ClassElement {
	for (let each = node.parent; each !== undefined; each = each.parent) {
		if ((ts.isClassElement(each) && ts.isClassLike(each.parent)) || ((ts.isMethodDeclaration(each) || ts.isAccessor(each)) && ts.isObjectLiteralExpression(each.parent))) {
			return each;
		}
	}

	throw new SyntaxError("'super' keyword unexpected here");
}

function superOf(node: ts.Node, scope: Scope): Super {
	const member = memberOf(node);
	const receiver = receiverOf(scope);

	if (ts.isObjectLiteralExpression(member.parent)) {
		let at = scope;

		while (!HOMES.has(at)) {
			at = at.parent;
		}

		return new Super(Object.getPrototypeOf(HOMES.get(at)) as object | null, receiver?.this);
	}

	let own: Own | undefined;

	for (let each = scope; own?.declaration !== member.parent; each = each.parent) {
		own = OWN.get(each);
	}

	if (receiver?.this === UNINITIALIZED) {
		throw beforeSuper();
	}

	const home = has(member, ts.SyntaxKind.StaticKeyword) || ts.isClassStaticBlockDeclaration(member)
		? own.made
		: (own.made as { "prototype": object }).prototype;

	return new Super(Object.getPrototypeOf(home) as object | null, receiver?.this);
}

// A class's name: its own, or one without is named for where it's put, as an anonymous function is, and `export default
// class` is default.
function classNameOf(declaration: ts.ClassLikeDeclaration): string {
	if (declaration.name !== undefined) {
		return declaration.name.text;
	}

	return ts.isClassDeclaration(declaration)
		? "default"
		: namedFor(declaration);
}

// A class, declared or as an expression: phase 0 evaluates what it extends, if it does, each phase after it a computed
// name, in order, and the last makes it, then puts its static fields on it. A declaration is bound when it's reached, not before, as `let` is; an expression's name is
// bound only inside it, and its value is the class.
function defining(machine: Machine, frame: Frame): void {
	const node = frame.node as ts.ClassLikeDeclaration;
	const base = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0].expression;

	const names = computed(node);

	if (frame.phase === 0 && base === undefined) {
		machine.values.push(undefined);
	} else if (frame.phase === 0) {
		machine.evaluate(base);
	} else if (frame.phase <= names.length) {
		machine.evaluate((names[frame.phase - 1].name as ts.ComputedPropertyName).expression);
	}

	if (frame.phase <= names.length) {
		frame.phase += 1;

		return;
	}

	// (each as the language makes a key of it: a symbol stays one, and anything else is its string)
	const keys = new Map(machine.values.splice(machine.values.length - names.length).map((key, index) => [
		names[index],
		keyFrom(key)
	]));
	const scope = ts.isClassDeclaration(node)
		? frame.scope
		: new Scope(frame.scope);
	const made = classOf(machine, node, scope, machine.values.pop(), keys);

	// (`export default class`'s binding is the module's default)
	if (ts.isClassDeclaration(node)) {
		scope.bindings.set(node.name?.text ?? "default", made);
		machine.frames.pop();
	} else {
		if (node.name !== undefined) {
			scope.bindings.set(node.name.text, made);
			scope.constants.add(node.name.text);
		}

		machine.leave(made);
	}

	statics(machine, made);
}

export const CLASSES_HANDLERS: [ts.SyntaxKind, Handler][] = [
	[ts.SyntaxKind.ClassDeclaration, defining],
	[ts.SyntaxKind.ClassExpression, defining],
	[
		ts.SyntaxKind.ThisKeyword,
		function(machine, frame) {
			const receiver = receiverOf(frame.scope);

			if (receiver?.this === UNINITIALIZED) {
				throw beforeSuper();
			}

			machine.leave(receiver?.this);
		}
	],
	// (only `super.name` and `super[key]` reach it: `super(...)` is a call's own)
	[
		ts.SyntaxKind.SuperKeyword,
		function(machine, frame) {
			machine.leave(superOf(frame.node, frame.scope));
		}
	],
	// Its block runs in a scope of its own, whose `this` is the class.
	[
		ts.SyntaxKind.ClassStaticBlockDeclaration,
		function(machine, frame) {
			if (frame.phase === 0) {
				const { body } = frame.node as ts.ClassStaticBlockDeclaration;
				const scope = new Scope(frame.scope);

				hoistVars(body, scope);
				frame.phase = 1;
				machine.enter(body, scope);
			} else {
				machine.frames.pop();
			}
		}
	],
	// A field: phase 0 evaluates its initializer, in a scope whose `this` is what it's put on, and phase 1 puts it there,
	// undefined where it has none, as the language defines it.
	[
		ts.SyntaxKind.PropertyDeclaration,
		function(machine, frame) {
			const field = frame.node as ts.PropertyDeclaration;

			if (frame.phase === 0) {
				frame.phase = 1;

				if (field.initializer === undefined) {
					machine.values.push(undefined);
				} else {
					machine.evaluate(field.initializer);
				}

				return;
			}

			const instance = receiverOf(frame.scope).this as object;
			const key = keyOf(field, frame.scope);

			machine.wrote(machine.bornOf(instance), String(key));
			machine.origins?.holding(instance, ts.isPrivateIdentifier(field.name)
				? privateName(frame.scope, field.name)
				: key);

			if (ts.isPrivateIdentifier(field.name)) {
				const { values } = privateName(frame.scope, field.name);

				if (values.has(instance)) {
					throw new TypeError(`Cannot initialize ${String(key)} twice on the same object`);
				}

				values.set(instance, machine.values.pop());
			} else {
				Object.defineProperty(instance, key, {
					"value": machine.values.pop(),
					"writable": true,
					"enumerable": true,
					"configurable": true
				});
			}

			machine.frames.pop();
		}
	],
	// A derived class's implicit constructor, `constructor(...values) { super(...values); }`, on its `extends` clause's
	// frame: phase 0 calls `super`, phase 1 has what it gave, and phase 2 returns.
	[
		ts.SyntaxKind.HeritageClause,
		function(machine, frame) {
			if (frame.phase === 0) {
				supering(machine, frame, frame.value as unknown[]);
			} else if (frame.phase === 1) {
				initialized(machine, frame);
			} else {
				machine.leave(undefined);

				return;
			}

			frame.phase += 1;
		}
	]
];
