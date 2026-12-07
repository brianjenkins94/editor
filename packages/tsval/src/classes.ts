import type { Constructor, Receiver } from "./bindings";
import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { ambient, arity, Class, CLASSES, Closure, closure, NotYet, notYet, receiverOf, Scope, UNINITIALIZED } from "./bindings";
import { called, calling } from "./purity";

// A `super(...)` under way, on its frame: the constructor's `this` it gives, and, where the base is a class of the
// program's, what the base's construction is giving.
interface Supering { "receiver": Receiver; "inner"?: Receiver }

function has(node: ts.Node, kind: ts.SyntaxKind): boolean {
	return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

// The key a member is put under.
function keyOf(member: ts.ClassElement): string {
	const { name } = member;

	if (name !== undefined && ts.isPrivateIdentifier(name)) {
		throw new NotYet("A class's private #names are not yet implemented.");
	}

	if (name === undefined || ts.isComputedPropertyName(name)) {
		throw new NotYet("A class's computed member names are not yet implemented.");
	}

	return name.text;
}

// What a class can have that tsval doesn't build yet.
function unbuilt(member: ts.ClassElement): void {
	if (ts.canHaveDecorators(member) && ts.getDecorators(member) !== undefined) {
		throw new NotYet("Decorators are not yet implemented.");
	}

	if (ts.isClassStaticBlockDeclaration(member)) {
		throw new NotYet("A class's static blocks are not yet implemented.");
	}

	if (has(member, ts.SyntaxKind.StaticKeyword)) {
		throw new NotYet("A class's static members are not yet implemented.");
	}

	if (ts.isConstructorDeclaration(member) && member.parameters.some((parameter) => ts.getModifiers(parameter) !== undefined)) {
		throw new NotYet("A constructor's parameter properties are not yet implemented.");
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

// What a class's members put on its prototype: its methods and accessors, which aren't enumerable, as the language's
// aren't. Its constructor and fields are kept for `new`.
function members(machine: Machine, declaration: ts.ClassDeclaration, scope: Scope, prototype: object) {
	let body: Closure | undefined;
	const fields: ts.PropertyDeclaration[] = [];

	declaration.members.forEach(unbuilt);

	for (const member of declaration.members.filter((each) => !inert(each))) {
		if (ts.isConstructorDeclaration(member)) {
			body = new Closure(member, scope);
		} else if (ts.isPropertyDeclaration(member)) {
			keyOf(member);
			fields.push(member);
		} else if (!ts.isMethodDeclaration(member) && !ts.isGetAccessorDeclaration(member) && !ts.isSetAccessorDeclaration(member)) {
			throw notYet(member);
		} else if (ts.isMethodDeclaration(member)) {
			Object.defineProperty(prototype, keyOf(member), {
				"value": closure(machine, member, scope),
				"writable": true,
				"enumerable": false,
				"configurable": true
			});
		} else {
			// (a getter and a setter of one name make one property)
			Object.defineProperty(prototype, keyOf(member), {
				[ts.isGetAccessorDeclaration(member)
					? "get"
					: "set"]: closure(machine, member, scope),
				"enumerable": false,
				"configurable": true
			});
		}
	}

	return { "body": body, "fields": fields };
}

// A class of the program's, as the real constructor it's bound to: `new` on it from native code constructs it to its
// end (Machine.nested), and its prototype inherits from its base's, as its statics would from its base.
export function classOf(machine: Machine, declaration: ts.ClassDeclaration, scope: Scope, base: unknown): Constructor {
	const { name } = declaration;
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
			throw new TypeError(`Class constructor ${name.text} cannot be invoked without 'new'`);
		}

		let receiver: Receiver;
		const returned = machine.nested(function() {
			receiver = construct(machine, made as unknown as Constructor, values, target);
		});

		return constructed(receiver, returned);
	}

	const { body, fields } = members(machine, declaration, scope, prototype);
	const length = arity(body?.declaration);

	Object.defineProperty(prototype, "constructor", {
		"value": made,
		"writable": true,
		"enumerable": false,
		"configurable": true
	});
	Object.defineProperty(made, "prototype", { "value": prototype, "writable": false });
	Object.defineProperty(made, "name", { "value": name.text });
	Object.defineProperty(made, "length", { "value": length });

	if (heritage !== undefined) {
		Object.setPrototypeOf(made, base as Constructor | null ?? Function.prototype);
	}

	CLASSES.set(made, new Class(declaration, scope, base, body, fields));

	return machine.made(made as unknown as Constructor);
}

// A class's fields, put on `this` in order, each from a frame of its own: they go above what's on the stack, so they're
// put before what's under them runs.
function initialize(machine: Machine, klass: Class, receiver: Receiver): void {
	const scope = new Scope(klass.scope, receiver);

	for (const field of klass.fields.toReversed()) {
		machine.frames.push({ "node": field, "phase": 0, "scope": scope });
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
		machine.frames.push({
			"node": klass.heritage,
			"phase": 0,
			"scope": new Scope(klass.scope, receiver),
			"value": values
		});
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
		throw new ReferenceError("Must call super constructor in derived class before accessing 'this' or returning from derived constructor");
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
	initialize(machine, CLASSES.get(receiver.home), receiver);

	return instance;
}

export const CLASSES_HANDLERS: [ts.SyntaxKind, Handler][] = [
	[
		ts.SyntaxKind.ThisKeyword,
		function(machine, frame) {
			const receiver = receiverOf(frame.scope);

			if (receiver?.this === UNINITIALIZED) {
				throw new ReferenceError("Must call super constructor in derived class before accessing 'this' or returning from derived constructor");
			}

			machine.leave(receiver?.this);
		}
	],
	[
		ts.SyntaxKind.SuperKeyword,
		function() {
			throw new NotYet("A super property, as super.method(), is not yet implemented.");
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
					machine.enter(field.initializer);
				}

				return;
			}

			const instance = receiverOf(frame.scope).this as object;
			const key = keyOf(field);

			machine.wrote(machine.bornOf(instance), key);
			Object.defineProperty(instance, key, {
				"value": machine.values.pop(),
				"writable": true,
				"enumerable": true,
				"configurable": true
			});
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
