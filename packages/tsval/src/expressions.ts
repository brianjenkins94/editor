import type { Callable, Constructor, Receiver } from "./bindings";
import type { Resumption } from "./generators";
import type { Frame, Handler, Intrinsic, Machine, Settled } from "./machine";
import ts from "typescript";
import { afterExpression, CLASSES, closure, CLOSURES, isAsync, isGenerator, keyed, keyFrom, NotYet, notYet, property, receiverOf, Scope } from "./bindings";
import { construct, constructed, initialized, methodScope, privateName, readPrivate, readSuper, Super, supering } from "./classes";
import { CLOCK_CALLS, CLOCK_CONSTRUCTS } from "./clock";
import { generator, inPlace, resumeInPlace } from "./generators";
import { Module, packageNamespace } from "./module";
import { PROMISE_CALLS, PROMISE_CONSTRUCTS } from "./promises";
import { called, calling } from "./purity";
import { asyncIterator, returning } from "./statements";
import { TIMER_CALLS } from "./timers";

// (read off TypeScript once: its exports are in dictionary mode, so each read is a lookup)
const { isAsExpression, isComputedPropertyName, isElementAccessExpression, isGetAccessorDeclaration, isIdentifier, isMethodDeclaration, isNonNullExpression, isNumericLiteral, isOmittedExpression, isOptionalChain, isParenthesizedExpression, isPrivateIdentifier, isPropertyAccessExpression, isPropertyAssignment, isSatisfiesExpression, isSetAccessorDeclaration, isShorthandPropertyAssignment, isSpreadAssignment, isSpreadElement, isStringLiteral, isTemplateExpression, isTypeAssertionExpression } = ts;

const { "OmittedExpression": OMITTED_EXPRESSION, "SpreadElement": SPREAD_ELEMENT, "ImportKeyword": IMPORT_KEYWORD, "SuperKeyword": SUPER_KEYWORD } = ts.SyntaxKind;

// What only wraps an expression: its value is the expression's. (a spread's too: what takes it spreads it)
// `a?.b.c` is undefined at a nullish `a`, and so is the rest of the chain: the link that meets it leaves this, each later
// link passes it on, and the chain's last leaves undefined.
export const SHORT = Symbol("short-circuited");

// (whether the chain goes on past this link: `.c` after `a?.b`, but not after `(a?.b)`)
function shortened(node: ts.Expression): unknown {
	const { parent } = node;

	return isOptionalChain(parent) && (parent as ts.PropertyAccessExpression).expression === node
		? SHORT
		: undefined;
}

export function numeric(node: ts.NumericLiteral): number {
	return Number(node.text.replaceAll("_", ""));
}

const wrapped = afterExpression(function(machine, frame, value) {
	machine.leave(value);
});

// The method a call calls, if it calls one: a property read, through parentheses and what only types it, as
// `(host.who)()` and `host[key]!()` keep `host` as their `this`. Parentheses end an optional chain, so `(a?.b)()` calls
// what `a?.b` is.
interface Method { "method": ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined; "parenthesized": boolean }

// (each callee's, worked out once: a call asks at each of its phases)
const METHODS = new WeakMap<ts.Expression, Method>();

function methodOf(callee: ts.Expression): Method {
	let found = METHODS.get(callee);

	if (found === undefined) {
		found = findMethod(callee);
		METHODS.set(callee, found);
	}

	return found;
}

function findMethod(callee: ts.Expression): Method {
	let method = callee;
	let parenthesized = false;

	while (isParenthesizedExpression(method) || isAsExpression(method) || isSatisfiesExpression(method) || isNonNullExpression(method) || isTypeAssertionExpression(method)) {
		parenthesized ||= isParenthesizedExpression(method);
		method = method.expression;
	}

	return {
		"method": isPropertyAccessExpression(method) || isElementAccessExpression(method)
			? method
			: undefined,
		"parenthesized": parenthesized
	};
}

// What `object[key]` reads: a property, which for `super[key]` is its base's, read with its `this`.
function read(object: unknown, key: PropertyKey): unknown {
	return object instanceof Super
		? readSuper(object, key)
		: property(object, key);
}

// What `object.name` reads: a property, or what a #name has for it.
function member(frame: Frame, object: unknown, name: ts.MemberName): unknown {
	return isPrivateIdentifier(name)
		? readPrivate(privateName(frame.scope, name), object)
		: read(object, name.text);
}

// A call's phase 1, with the method's object, if it has one, on the stack: whether the call goes on to read the method.
// `a?.b()` is undefined at a nullish `a`, without calling anything, but `(a?.b)()` calls undefined.
function receive(machine: Machine, frame: Frame, method: ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined, parenthesized: boolean): boolean {
	const value = machine.values.at(-1);

	if (value !== SHORT && method?.questionDotToken !== undefined) {
		machine.observe(method, value);
	}

	if (value === SHORT || ((value === undefined || value === null) && method?.questionDotToken !== undefined)) {
		machine.values.pop();

		if (parenthesized) {
			machine.values.push(undefined, undefined);
			frame.phase = 3;
		} else {
			machine.leave(shortened(frame.node as ts.CallExpression));
		}

		return false;
	}

	if (method !== undefined && isElementAccessExpression(method)) {
		machine.evaluate(method.argumentExpression);
	}

	return true;
}

// A call's phase 2: what it calls, and its `this`, onto the stack, and whether the call goes on to its arguments. `f?.()`
// is undefined at a nullish `f`, without evaluating them.
function found(machine: Machine, frame: Frame, method: ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined): boolean {
	let fn: unknown;

	if (method === undefined) {
		fn = machine.values.pop();
		machine.values.push(undefined);
	} else if (isPropertyAccessExpression(method)) {
		fn = member(frame, machine.values.at(-1), method.name);
	} else {
		const key = machine.values.pop() as PropertyKey;

		fn = read(machine.values.at(-1), key);
	}

	// (`super.method()` is called with the caller's `this`)
	if (machine.values.at(-1) instanceof Super) {
		machine.values.push((machine.values.pop() as Super).receiver);
	}

	if ((fn === undefined || fn === null) && (frame.node as ts.CallExpression).questionDotToken !== undefined) {
		machine.values.pop();
		machine.leave(shortened(frame.node as ts.CallExpression));

		return false;
	}

	machine.values.push(fn);

	return true;
}

// A call's arguments, off the values stack: one value each, and a spread's each of what it iterates.
function argumentsOf(machine: Machine, args: ts.NodeArray<ts.Expression>): unknown[] {
	const values = machine.values.splice(machine.values.length - args.length);

	if (!args.some((arg) => arg.kind === SPREAD_ELEMENT || arg.kind === OMITTED_EXPRESSION)) {
		return values;
	}

	const spread: unknown[] = [];

	for (const [index, arg] of args.entries()) {
		if (isSpreadElement(arg)) {
			machine.origins?.contents(values[index]);

			for (const value of values[index] as Iterable<unknown>) {
				spread.push(value);
			}
		} else if (isOmittedExpression(arg)) {
			// (an array's hole, `[1, , 3]`)
			spread.length += 1;
		} else {
			spread.push(values[index]);
		}
	}

	return spread;
}

// A method in an object literal, as `{ fetch() { … } }`, or an accessor: a function, put on it by its name, or the key a
// computed one gave.
function putMethod(machine: Machine, object: object, method: ts.MethodDeclaration | ts.AccessorDeclaration, scope: Scope, key: PropertyKey): void {
	const fn = closure(machine, method, methodScope(method, object, scope));

	if (isComputedPropertyName(method.name)) {
		keyed(fn, key);
	}

	if (isMethodDeclaration(method)) {
		putOwn(object, key, fn);
	} else {
		putAccessor(object, method, key, fn);
	}
}

// (as its own, whatever it inherits by that name, as `__proto__`)
function putOwn(object: object, key: PropertyKey, value: unknown): void {
	Object.defineProperty(object, key, {
		"value": value,
		"writable": true,
		"enumerable": true,
		"configurable": true
	});
}

// An object's get or set, as a property: a get and a set of one name are one property, whichever comes first.
function putAccessor(object: object, accessor: ts.AccessorDeclaration, name: PropertyKey, value: unknown): void {
	const before = Object.getOwnPropertyDescriptor(object, name);

	Object.defineProperty(object, name, {
		...before !== undefined && !("value" in before)
			? before
			: {},
		[isGetAccessorDeclaration(accessor)
			? "get"
			: "set"]: value,
		"enumerable": true,
		"configurable": true
	});
}

// What `{ ...value }` copies: its own enumerable properties, each as its own property here.
function spread(object: object, value: unknown): void {
	if (value === undefined || value === null) {
		return;
	}

	const source = new Object(value) as Record<PropertyKey, unknown>;

	for (const key of Reflect.ownKeys(source)) {
		if (Object.prototype.propertyIsEnumerable.call(source, key)) {
			putOwn(object, key, source[key]);
		}
	}
}

// `import(specifier)`: a promise of what a static import of it would bind whole. A module of the program's runs as a task
// of its own, as an async call does, and the promise has its namespace once it's run; a package's is what the host loads.
// One that can't be found rejects the promise.
function dynamicImport(machine: Machine, frame: Frame): void {
	if (frame.phase === 0) {
		machine.evaluate((frame.node as ts.CallExpression).arguments[0]);
		frame.phase = 1;

		return;
	}

	const specifier = machine.values.pop() as string;
	const from = frame.node.getSourceFile().fileName;

	machine.leave(machine.spawn(function(each) {
		const imported = each.source(specifier, from);

		if (imported instanceof Module) {
			// (the module's frame leaves no value, so the task ends with the namespace under it)
			each.values.push(imported.namespace(each));
			each.start(imported);
		} else {
			const settling = each.settlingOf(specifier, from);

			each.values.push(settling === undefined
				? packageNamespace(imported)
				: settling.then(() => packageNamespace(imported)));
		}
	}));
}

// `super(...)` in a constructor: one phase per argument, then the base constructs `this` (supering), then the class's
// fields are put on it (initialized), and the phase after has `this`, its value.
function superCall(machine: Machine, frame: Frame): void {
	const { "arguments": args } = frame.node as ts.CallExpression;

	if (frame.phase < args.length) {
		machine.evaluate(args[frame.phase]);
	} else if (frame.phase === args.length) {
		supering(machine, frame, argumentsOf(machine, args));
	} else if (frame.phase === args.length + 1) {
		frame.value = initialized(machine, frame);
	} else {
		machine.leave(frame.value);

		return;
	}

	frame.phase += 1;
}

// What the machine answers itself when the program calls or constructs it (Intrinsic).
const CALLS = new Map<unknown, Intrinsic>([
	...PROMISE_CALLS,
	...CLOCK_CALLS,
	...TIMER_CALLS
]);

const CONSTRUCTS = new Map([
	...PROMISE_CONSTRUCTS,
	...CLOCK_CONSTRUCTS
]);

// A function the host put in the place of one the machine answers itself, as almostnode puts a Promise.prototype.then that
// carries an AsyncLocalStorage's stores, is answered as that one is.
export function standIn(placed: unknown, original: unknown): void {
	const intrinsic = CALLS.get(original);

	if (intrinsic !== undefined) {
		CALLS.set(placed, intrinsic);
		PROMISE_CALLS.set(placed, intrinsic);
	}
}

const { "apply": APPLY, "bind": BIND, "call": CALL } = Function.prototype as unknown as Record<string, unknown>;

// What a function `bind` made stands for: what it calls, with what `this` and what first.
const BOUND = new WeakMap<object, { "fn": unknown; "receiver": unknown; "values": unknown[] }>();

// A call through `call`, `apply` or a bound function is the call it stands for, so what tsval answers itself, as the
// run's clock, it answers however it's reached: `Date.now.bind(Date)()` reads the run's.
function through(fn: unknown, receiver: unknown, values: unknown[]): [unknown, unknown, unknown[]] {
	for (;;) {
		const bound = BOUND.get(fn as object);

		if (fn === CALL && typeof receiver === "function") {
			[fn, receiver, values] = [
				receiver,
				values[0],
				values.slice(1)
			];
		} else if (fn === APPLY && typeof receiver === "function") {
			[fn, receiver, values] = [
				receiver,
				values[0],
				values[1] === undefined || values[1] === null
					? []
					: Array.from(values[1] as ArrayLike<unknown>)
			];
		} else if (bound === undefined) {
			return [fn, receiver, values];
		} else {
			[fn, receiver, values] = [
				bound.fn,
				bound.receiver,
				[
					...bound.values,
					...values
				]
			];
		}
	}
}

// A call's last phase, with what it calls and its `this` on the stack: a function of the program's has its frames pushed
// in place of the call's, and the host's is called at once.
// (the language's eval, which a program is given as it is: compared, never called here)
const EVAL = Reflect.get(globalThis, "eval") as unknown;

function invoke(machine: Machine, callee: ts.Expression, given: unknown[]): void {
	const [fn, receiver, values] = through(machine.values.pop(), machine.values.pop(), given);
	const own = CLOSURES.get(fn as object);

	// (through `call` or a spread, which argument is which isn't followed: each comes from all of them)
	if (own !== undefined && values === given && !(machine.frames.at(-1).node as ts.CallExpression).arguments?.some(isSpreadElement)) {
		machine.origins?.passing(given.length);
	}

	if (own === undefined && typeof fn !== "function") {
		throw new TypeError(`${callee.getText()} is not a function`);
	}

	// (a direct eval sees the caller's scope, which native eval can't: an indirect one, as `(0, eval)(code)`, runs globally)
	if (fn === EVAL && isIdentifier(callee) && callee.text === "eval") {
		throw new NotYet("A direct eval is not yet implemented.");
	}

	if (own !== undefined && isGenerator(own.declaration)) {
		machine.leave(generator(machine, fn as object, own, values, { "this": receiver }, isAsync(own.declaration)));
	} else if (own !== undefined && isAsync(own.declaration)) {
		machine.frames.pop();
		machine.callAsync(own, values, { "this": receiver });
	} else if (own !== undefined) {
		machine.frames.pop();
		machine.call(own, values, { "this": receiver });
	} else if (inPlace(fn, receiver, values) !== undefined) {
		machine.frames.pop();
		resumeInPlace(machine, receiver as object, inPlace(fn, receiver, values));
	} else {
		const intrinsic = CALLS.get(fn);

		calling(machine, fn, receiver, values, false);

		const value = intrinsic === undefined
			? Reflect.apply(fn as (...values: unknown[]) => unknown, receiver, values)
			: intrinsic(machine, receiver, values);

		if (fn === BIND && typeof receiver === "function") {
			BOUND.set(value as object, {
				"fn": receiver,
				"receiver": values[0],
				"values": values.slice(1)
			});
		}

		machine.leave(called(machine, fn, value, false));
	}
}

// What a tagged template gives its tag first: its strings, cooked and `raw`, frozen, and the same array each time the
// site runs, as a tag that caches by them relies on.
const STRINGS = new WeakMap<ts.TaggedTemplateExpression, TemplateStringsArray>();

function stringsOf(node: ts.TaggedTemplateExpression): TemplateStringsArray {
	const { template } = node;

	if (!STRINGS.has(node)) {
		const parts: ts.TemplateLiteralLikeNode[] = isTemplateExpression(template)
			? template.templateSpans.map((span) => span.literal)
			: [];

		parts.unshift(isTemplateExpression(template)
			? template.head
			: template);

		const strings = parts.map((part) => part.text);
		// (raw as the language has it, with a line's end as \n, where TypeScript keeps the file's)
		const raw = Object.freeze(parts.map((part) => part.rawText.replaceAll(/\r\n?/gu, "\n")));

		Object.defineProperty(strings, "raw", { "value": raw });
		STRINGS.set(node, Object.freeze(strings) as unknown as TemplateStringsArray);
	}

	return STRINGS.get(node);
}

// Whether `new` can construct a function of the program's: a plain one, not an arrow, a method, async or a generator.
function constructs(declaration: Callable): boolean {
	return (ts.isFunctionDeclaration(declaration) || ts.isFunctionExpression(declaration)) && !isAsync(declaration) && !isGenerator(declaration);
}

// What a `yield*` delegates to, while it does.
const DELEGATED = new WeakMap<Frame, Iterator<unknown>>();

// `yield* iterable` in an async generator: as in any other, but what its iterator gives is awaited, phase 2, before it's
// yielded, and what the generator is resumed with goes on to it in phase 3. One resumed with a return ends with it, phase 4.
function delegateAsync(machine: Machine, frame: Frame, node: ts.YieldExpression): void {
	if (frame.phase === 0) {
		machine.evaluate(node.expression);
		frame.phase = 1;

		return;
	}

	if (frame.phase === 1) {
		const iterator = asyncIterator(machine.values.pop() as Iterable<unknown> & AsyncIterable<unknown>);

		DELEGATED.set(frame, iterator);
		machine.awaiting = { "frame": frame, "value": iterator.next() };
		frame.phase = 2;

		return;
	}

	const iterator = DELEGATED.get(frame);

	if (frame.phase === 3) {
		const resumption = frame.value as Resumption;
		const returns = "returned" in resumption;

		if ("thrown" in resumption && iterator.throw === undefined) {
			void iterator.return?.();

			throw new TypeError("The iterator does not provide a 'throw' method");
		}

		machine.awaiting = {
			"frame": frame,
			"value": "thrown" in resumption
				? iterator.throw(resumption.thrown)
				: returns && iterator.return === undefined
					? { "value": resumption.returned, "done": true }
					: returns
						? iterator.return(resumption.returned)
						: iterator.next(resumption.value)
		};
		frame.phase = returns
			? 4
			: 2;

		return;
	}

	if ("thrown" in (frame.value as Settled)) {
		throw (frame.value as { "thrown": unknown }).thrown;
	}

	const { value, done } = (frame.value as { "value": IteratorResult<unknown> }).value;

	if (done !== true) {
		machine.yielding = { "frame": frame, "value": value };
		frame.phase = 3;
	} else if (frame.phase === 4) {
		returning(machine, value);
	} else {
		machine.leave(value);
	}
}

// `yield* iterable`, as BABLR's grammars delegate to one another: phase 0 evaluates what it delegates to, and phase 1 takes
// its iterator and asks it for its first value. Each value it gives is yielded as the generator's own, and what the
// generator is resumed with goes on to it, phase 2: a value to its next, a throw to its throw, a return to its return.
// Once it's done, its last value is the expression's.
function delegate(machine: Machine, frame: Frame, node: ts.YieldExpression): void {
	if (isAsync(ts.findAncestor(node.parent, ts.isFunctionLike))) {
		delegateAsync(machine, frame, node);

		return;
	}

	if (frame.phase === 0) {
		machine.evaluate(node.expression);
		frame.phase = 1;

		return;
	}

	let result: IteratorResult<unknown>;

	if (frame.phase === 1) {
		const iterator = (machine.values.pop() as Iterable<unknown>)[Symbol.iterator]();

		DELEGATED.set(frame, iterator);
		result = iterator.next();
	} else {
		const iterator = DELEGATED.get(frame);
		const resumption = frame.value as Resumption;

		if ("thrown" in resumption && iterator.throw === undefined) {
			iterator.return?.();

			throw new TypeError("The iterator does not provide a 'throw' method");
		}

		if ("returned" in resumption && iterator.return === undefined) {
			returning(machine, resumption.returned);

			return;
		}

		if ("thrown" in resumption) {
			result = iterator.throw(resumption.thrown);
		} else if ("returned" in resumption) {
			result = iterator.return(resumption.returned);

			if (result.done === true) {
				returning(machine, result.value);

				return;
			}
		} else {
			result = iterator.next(resumption.value);
		}
	}

	if (result.done === true) {
		DELEGATED.delete(frame);
		machine.leave(result.value);

		return;
	}

	machine.yielding = { "frame": frame, "value": result.value };
	frame.phase = 2;
}

export const EXPRESSIONS: [ts.SyntaxKind, Handler][] = [
	[
		ts.SyntaxKind.MetaProperty,
		function(machine, frame) {
			const node = frame.node as ts.MetaProperty;

			// (`new.target`: what its call's `new` constructed, undefined for a plain call; an arrow's is its function's)
			if (node.keywordToken === ts.SyntaxKind.NewKeyword) {
				machine.leave(receiverOf(frame.scope)?.newTarget);

				return;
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
				machine.evaluate(node.expression);
			} else if (frame.phase === 1) {
				const object = machine.values.at(-1);

				if (object === SHORT) {
					machine.values.pop();
					machine.leave(shortened(node));

					return;
				}

				if (node.questionDotToken !== undefined) {
					machine.observe(node, object);
				}

				if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
					machine.values.pop();
					machine.leave(shortened(node));

					return;
				}

				machine.evaluate(node.argumentExpression);
			} else {
				const key = machine.values.pop() as PropertyKey;
				const object = machine.values.pop();

				machine.origins?.member(object, key);
				machine.leave(read(object, key));

				return;
			}

			frame.phase += 1;
		}
	],
	[ts.SyntaxKind.ParenthesizedExpression, wrapped],
	[ts.SyntaxKind.AsExpression, wrapped],
	[ts.SyntaxKind.SatisfiesExpression, wrapped],
	[ts.SyntaxKind.NonNullExpression, wrapped],
	[ts.SyntaxKind.TypeAssertionExpression, wrapped],
	[ts.SyntaxKind.SpreadElement, wrapped],
	// Phase 0 evaluates the constructor, then one phase per argument. A class of the program's constructs on the stack
	// (construct), and the phase after has what its constructor returned.
	[
		ts.SyntaxKind.NewExpression,
		function(machine, frame) {
			const { expression, "arguments": args = ts.factory.createNodeArray() } = frame.node as ts.NewExpression;

			if (frame.phase === 0) {
				machine.evaluate(expression);
			} else if (frame.phase - 1 < args.length) {
				machine.evaluate(args[frame.phase - 1]);
			} else if (frame.phase - 1 > args.length) {
				machine.leave(constructed(frame.value as Receiver, machine.values.pop()));

				return;
			} else {
				const values = argumentsOf(machine, args);
				const constructor = machine.values.pop();

				if (typeof constructor !== "function") {
					throw new TypeError(`${expression.getText()} is not a constructor`);
				}

				if (CLASSES.has(constructor as object)) {
					frame.value = construct(machine, constructor as Constructor, values, constructor as Constructor);
					frame.phase += 1;

					return;
				}

				const own = CLOSURES.get(constructor);

				if (own !== undefined && !constructs(own.declaration)) {
					throw new TypeError(`${expression.getText()} is not a constructor`);
				}

				if (own !== undefined) {
					const prototype = Reflect.get(constructor, "prototype") as unknown;
					const receiver: Receiver = {
						"this": machine.made(Object.create(typeof prototype === "object" && prototype !== null
							? prototype
							: Object.prototype)),
						"newTarget": constructor as Constructor
					};

					frame.value = receiver;
					frame.phase += 1;
					machine.call(own, values, receiver);

					return;
				}

				const intrinsic = CONSTRUCTS.get(constructor);

				calling(machine, constructor, undefined, values, true);
				machine.leave(called(machine, constructor, intrinsic === undefined
					? Reflect.construct(constructor as new (...values: unknown[]) => unknown, values)
					: intrinsic(machine, undefined, values), true));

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
	// A named one sees its own name, as `setTimeout(function poll() { … }, 500)` calls itself again.
	[
		ts.SyntaxKind.FunctionExpression,
		function(machine, frame) {
			const node = frame.node as ts.FunctionExpression;

			const scope = node.name === undefined
				? frame.scope
				: new Scope(frame.scope);
			const fn = closure(machine, node, scope);

			if (node.name !== undefined) {
				scope.bindings.set(node.name.text, fn);
			}

			machine.leave(fn);
		}
	],
	// A method's object is kept as its `this` (methodOf): phase 0 evaluates the object, or the callee where it isn't a
	// method, 1 a key in brackets, 2 reads the method, then one phase per argument.
	[
		ts.SyntaxKind.CallExpression,
		function(machine, frame) {
			const { "expression": callee, "arguments": args } = frame.node as ts.CallExpression;
			const { method, parenthesized } = methodOf(callee);

			if (callee.kind === IMPORT_KEYWORD) {
				dynamicImport(machine, frame);

				return;
			}

			if (callee.kind === SUPER_KEYWORD) {
				superCall(machine, frame);

				return;
			}

			if (frame.phase === 0) {
				machine.evaluate(method?.expression ?? callee);
			} else if (frame.phase === 1) {
				if (!receive(machine, frame, method, parenthesized)) {
					return;
				}
			} else if (frame.phase === 2) {
				if (!found(machine, frame, method)) {
					return;
				}
			} else if (frame.phase - 3 < args.length) {
				machine.evaluate(args[frame.phase - 3]);
			} else {
				invoke(machine, callee, argumentsOf(machine, args));

				return;
			}

			frame.phase += 1;
		}
	],
	// As a call, with the tag what it calls: then one phase per substitution, and the tag is given the site's strings
	// before them.
	[
		ts.SyntaxKind.TaggedTemplateExpression,
		function(machine, frame) {
			const { tag, template } = frame.node as ts.TaggedTemplateExpression;
			const { method, parenthesized } = methodOf(tag);
			const spans = isTemplateExpression(template)
				? template.templateSpans
				: [];

			if (frame.phase === 0) {
				machine.evaluate(method?.expression ?? tag);
			} else if (frame.phase === 1) {
				receive(machine, frame, method, parenthesized);
			} else if (frame.phase === 2) {
				found(machine, frame, method);
			} else if (frame.phase - 3 < spans.length) {
				machine.evaluate(spans[frame.phase - 3].expression);
			} else {
				const values = machine.values.splice(machine.values.length - spans.length);

				values.unshift(stringsOf(frame.node as ts.TaggedTemplateExpression));
				invoke(machine, tag, values);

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
				machine.evaluate(node.expression);
				frame.phase = 1;

				return;
			}

			const object = machine.values.pop();

			if (object === SHORT) {
				machine.leave(shortened(node));

				return;
			}

			if (node.questionDotToken !== undefined) {
				machine.observe(node, object);
			}

			if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
				machine.leave(shortened(node));

				return;
			}

			machine.origins?.member(object, isPrivateIdentifier(node.name)
				? privateName(frame.scope, node.name)
				: node.name.text);
			machine.leave(member(frame, object, node.name));
		}
	],
	// Phase 0 evaluates what's awaited, and phase 1 hands it to the task, which stops here until it settles. Phase 2 has
	// what it settled to: its value, or what it threw, thrown here.
	[
		ts.SyntaxKind.AwaitExpression,
		function(machine, frame) {
			if (frame.phase === 0) {
				machine.evaluate((frame.node as ts.AwaitExpression).expression);
				frame.phase = 1;
			} else if (frame.phase === 1) {
				machine.awaiting = {
					"frame": frame,
					"value": machine.values.pop()
				};
				machine.origins?.awaits(frame, machine.awaiting.value);
				frame.phase = 2;
			} else if ("thrown" in (frame.value as Settled)) {
				throw (frame.value as { "thrown": unknown }).thrown;
			} else {
				machine.origins?.resumed(frame);
				machine.leave((frame.value as { "value": unknown }).value);
			}
		}
	],
	// Phase 0 evaluates what's yielded, which an async generator awaits in phase 1. Phase 2 hands it to the generator's
	// task, which stops here until it's resumed, and phase 3 has what it was resumed with: a value, what's thrown here, or
	// a return from here.
	[
		ts.SyntaxKind.YieldExpression,
		function(machine, frame) {
			const node = frame.node as ts.YieldExpression;

			if (node.asteriskToken !== undefined) {
				delegate(machine, frame, node);

				return;
			}

			if (frame.phase === 0) {
				if (node.expression === undefined) {
					machine.values.push(undefined);
				} else {
					machine.evaluate(node.expression);
				}

				frame.phase = 1;
			} else if (frame.phase === 1) {
				const value = machine.values.pop();

				frame.phase = 2;

				if (isAsync(ts.findAncestor(node.parent, ts.isFunctionLike))) {
					machine.awaiting = { "frame": frame, "value": value };
				} else {
					frame.value = { "value": value };
				}
			} else if (frame.phase === 2) {
				const settled = frame.value as Settled;

				if ("thrown" in settled) {
					throw settled.thrown;
				}

				machine.yielding = { "frame": frame, "value": settled.value };
				frame.phase = 3;
			} else {
				const resumption = frame.value as Resumption;

				if ("thrown" in resumption) {
					throw resumption.thrown;
				}

				if ("returned" in resumption) {
					returning(machine, resumption.returned);
				} else {
					machine.leave(resumption.value);
				}
			}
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
			if (frame.phase === 0 && isIdentifier(expression) && !machine.declares(expression.text, frame.scope)) {
				machine.leave("undefined");
			} else if (frame.phase === 0) {
				machine.evaluate(expression);
				frame.phase = 1;
			} else {
				machine.leave(typeof machine.values.pop());
			}
		}
	],
	[
		ts.SyntaxKind.ConditionalExpression,
		function(machine, frame) {
			const { condition, whenTrue, whenFalse } = frame.node as ts.ConditionalExpression;

			if (frame.phase === 0) {
				machine.evaluate(condition);
			} else if (frame.phase === 1) {
				const truthy = Boolean(machine.values.pop());

				machine.arm(frame.node, truthy
					? 0
					: 1);
				machine.evaluate(truthy
					? whenTrue
					: whenFalse);
			} else {
				machine.leave(machine.values.pop());

				return;
			}

			frame.phase += 1;
		}
	],
	// One phase per property: each evaluates its value (`{ name }` its name's, and a method's or an accessor's is its
	// function), and the next puts it on the object, or, for `...value`, each of its own properties.
	[
		ts.SyntaxKind.ObjectLiteralExpression,
		function(machine, frame) {
			const { properties } = frame.node as ts.ObjectLiteralExpression;

			if (frame.phase === 0) {
				machine.values.push(machine.made({}));
			} else {
				const done = properties[frame.phase - 1];
				const method = isMethodDeclaration(done) || isGetAccessorDeclaration(done) || isSetAccessorDeclaration(done);
				const value = method
					? undefined
					: machine.values.pop();
				const computed = !isSpreadAssignment(done) && isComputedPropertyName(done.name);
				const key = computed
					? keyFrom(machine.values.pop())
					: (done.name as ts.StringLiteral | ts.Identifier | ts.NumericLiteral | undefined)?.text;
				const object = machine.values.at(-1) as Record<PropertyKey, unknown>;

				if (isSpreadAssignment(done)) {
					machine.origins?.contents(value);
					spread(object, value);
				} else if (method) {
					putMethod(machine, object, done, frame.scope, key);
				} else if (key !== "__proto__" || (isPropertyAssignment(done) && !computed)) {
					// (`"__proto__": value` written so gives it what it inherits from, as an assignment does)
					object[key] = value;
				} else {
					putOwn(object, key, value);
				}
			}

			const next = properties[frame.phase];

			if (next === undefined) {
				machine.leave(machine.values.pop());

				return;
			}

			if (isSpreadAssignment(next)) {
				machine.evaluate(next.expression);
			} else if (isShorthandPropertyAssignment(next) && next.objectAssignmentInitializer === undefined) {
				machine.evaluate(next.name);
			} else if (isMethodDeclaration(next) || isGetAccessorDeclaration(next) || isSetAccessorDeclaration(next)) {
				// (made once its key is, and put on it as the next phase starts)
				if (isComputedPropertyName(next.name)) {
					machine.evaluate(next.name.expression);
				}
			} else if (!isPropertyAssignment(next)) {
				throw notYet(next);
			} else if (isStringLiteral(next.name) || isIdentifier(next.name) || isNumericLiteral(next.name)) {
				machine.evaluate(next.initializer);
			} else if (isComputedPropertyName(next.name)) {
				// (the frame entered last runs first: `[key]` before its value)
				machine.enter(next.initializer);
				machine.enter(next.name.expression);
			} else {
				throw notYet(next.name);
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ArrayLiteralExpression,
		function(machine, frame) {
			const { elements } = frame.node as ts.ArrayLiteralExpression;

			if (frame.phase < elements.length) {
				if (isOmittedExpression(elements[frame.phase])) {
					machine.values.push(undefined);
				} else {
					machine.evaluate(elements[frame.phase]);
				}

				frame.phase += 1;
			} else {
				machine.leave(machine.made(argumentsOf(machine, elements)));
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
				machine.evaluate(templateSpans[frame.phase].expression);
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
			machine.leave(numeric(frame.node as ts.NumericLiteral));
		}
	],
	[
		ts.SyntaxKind.BigIntLiteral,
		function(machine, frame) {
			machine.leave(BigInt((frame.node as ts.BigIntLiteral).text.replaceAll("_", "").slice(0, -1)));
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
	],
	[
		ts.SyntaxKind.NullKeyword,
		function(machine) {
			machine.leave(null);
		}
	]
];
