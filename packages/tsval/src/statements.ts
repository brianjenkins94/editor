import type { Frame, Handler, Machine, Settled } from "./machine";
import ts from "typescript";
import { afterExpression, binds, bound, hoist, isAsync, lexical, NotYet, notYet, property, Scope, scoping } from "./bindings";
import { inPlace, isProgramGenerator, resumeInPlace } from "./generators";

// (read off TypeScript once: its exports are in dictionary mode, so each read is a lookup)
const { isArrayBindingPattern, isBreakStatement, isCaseClause, isDefaultClause, isForOfStatement, isFunctionLike, isIdentifier, isNumericLiteral, isOmittedExpression, isStringLiteral, isSwitchStatement, isTryStatement, isVariableDeclarationList, isVariableStatement } = ts;
const { "Let": LET, "Using": USING } = ts.NodeFlags;

const ARRAY_VALUES = Array.prototype[Symbol.iterator];
const STRING_VALUES = String.prototype[Symbol.iterator];

// How a for…of or an array pattern walks an array, or a string by code point: as the language's iterator does, by a
// place that's the walk's own property, so a fork keeps where it is (D-8).
interface Walk { "array": unknown[] | string | undefined; "index": number; "next": () => IteratorResult<unknown> }

function walkNext(this: Walk): IteratorResult<unknown> {
	if (typeof this.array === "string" && this.index < this.array.length) {
		const value = String.fromCodePoint(this.array.codePointAt(this.index));

		this.index += value.length;

		return { "value": value, "done": false };
	}

	if (Array.isArray(this.array) && this.index < this.array.length) {
		const value = this.array[this.index];

		this.index += 1;

		return { "value": value, "done": false };
	}

	this.array = undefined;

	return { "value": undefined, "done": true };
}

function iteratorOf(iterable: Iterable<unknown>): Iterator<unknown> {
	if (Array.isArray(iterable) && iterable[Symbol.iterator] === ARRAY_VALUES) {
		const walk: Walk = { "array": iterable, "index": 0, "next": walkNext };

		return walk;
	}

	if (typeof iterable === "string" && String.prototype[Symbol.iterator] === STRING_VALUES) {
		const walk: Walk = { "array": iterable, "index": 0, "next": walkNext };

		return walk;
	}

	return iterable[Symbol.iterator]();
}

// Whether a fork keeps where an iterator is: a walk, or a generator of the program's, which the fork holds (D-8).
export function walking(iterator: Iterator<unknown>): boolean {
	return iterator.next === walkNext || isProgramGenerator(iterator);
}

function inAsyncGenerator(node: ts.Node): boolean {
	const declaration = ts.findAncestor(node.parent, isFunctionLike) as ts.FunctionLikeDeclaration | undefined;

	return declaration?.asteriskToken !== undefined && isAsync(declaration);
}

function done(machine: Machine): void {
	machine.frames.pop();
}

export function isBody(node: ts.Node): boolean {
	return isFunctionLike(node.parent) && (node.parent as ts.FunctionLikeDeclaration).body === node;
}

// The key an object pattern's element reads: its property's name, or its own.
function keyOf(element: ts.BindingElement): string {
	const key = element.propertyName ?? element.name;

	if (!isIdentifier(key) && !isStringLiteral(key) && !isNumericLiteral(key)) {
		throw notYet(key);
	}

	return key.text;
}

// An iterator's next value. Until it's done, the frame keeps it to be closed, as `using` keeps what it declares, so one
// left early, by a return or a throw, has its `return()` called (dispose); one whose `next()` threw isn't closed.
function advance(frame: Frame): IteratorResult<unknown> {
	frame.disposables = undefined;

	return closes(frame, frame.iterator.next());
}

// (an iterator that gave a value is closed if what takes it is left early)
function closes(frame: Frame, next: IteratorResult<unknown>): IteratorResult<unknown> {
	const { iterator } = frame;

	if (next.done !== true) {
		frame.disposables = [
			{
				[Symbol.dispose]: function() {
					iterator.return?.();
				}
			}
		];
	}

	return next;
}

// What an element takes from what's taken apart: an array pattern's next value, an object pattern's property, or, for
// `...rest`, what's left.
function taken(frame: Frame, element: ts.BindingElement): unknown {
	const node = frame.node as ts.BindingPattern;

	if (isArrayBindingPattern(node) && element.dotDotDotToken !== undefined) {
		const rest: unknown[] = [];

		for (let next = advance(frame); next.done !== true; next = advance(frame)) {
			rest.push(next.value);
		}

		return rest;
	}

	if (isArrayBindingPattern(node)) {
		const next = advance(frame);

		return next.done === true
			? undefined
			: next.value;
	}

	if (element.dotDotDotToken === undefined) {
		return property(frame.value, keyOf(element));
	}

	const named = new Set(node.elements.filter((each) => each.dotDotDotToken === undefined).map(keyOf));

	return Object.fromEntries(Object.entries(frame.value as object).filter(([key]) => !named.has(key)));
}

// Two phases per element: the first finds its value (its default, where that's undefined), and the second declares
// it. An array pattern takes what the value iterates, in order, and an object pattern its properties.
function pattern(machine: Machine, frame: Frame): void {
	const node = frame.node as ts.BindingPattern;
	const element = node.elements[Math.floor(frame.phase / 2)];

	if (isArrayBindingPattern(node) && frame.phase === 0) {
		frame.iterator = iteratorOf(frame.value as Iterable<unknown>);
	}

	if (element === undefined) {
		dispose(frame);
		machine.frames.pop();
	} else if (isOmittedExpression(element)) {
		advance(frame);
		frame.phase += 2;
	} else if (frame.phase % 2 === 1) {
		frame.phase += 1;
		machine.declare(element.name, machine.values.pop(), frame.scope);
	} else {
		valueOrDefault(machine, taken(frame, element), element.initializer);
		frame.phase += 1;
	}
}

// `value`, or where it's undefined, what `initializer` evaluates to, as a default is taken.
function valueOrDefault(machine: Machine, value: unknown, initializer: ts.Expression | undefined): void {
	if (value === undefined && initializer !== undefined) {
		machine.evaluate(initializer);
	} else {
		machine.values.push(value);
	}
}

// What `using` declares is kept by the block it's declared in, the frame under its statement's, to be disposed of as
// that's left (dispose). A value that can't be is a TypeError where it's declared; null and undefined are let be.
function using(machine: Machine, frame: Frame, value: Disposable | null | undefined): void {
	if (value === null || value === undefined) {
		return;
	}

	if (typeof value[Symbol.dispose] !== "function") {
		throw new TypeError("The value of a using declaration must have a [Symbol.dispose]() method.");
	}

	const block = machine.frames[machine.frames.indexOf(frame) - 1];

	block.disposables = [
		...block.disposables ?? [],
		value
	];
}

// A `let`, `const` or `using` list, a statement's or a `for`'s: one phase evaluates a declaration's value, and the next
// declares it.
function declarations(machine: Machine, frame: Frame): void {
	const declarationList = isVariableStatement(frame.node)
		? frame.node.declarationList
		: frame.node as ts.VariableDeclarationList;
	const declaration = declarationList.declarations[Math.floor(frame.phase / 2)];

	lexical(declarationList);

	if (declaration === undefined) {
		machine.frames.pop();

		return;
	}

	if (frame.phase % 2 === 1) {
		const value = machine.values.pop();

		if (isIdentifier(declaration.name)) {
			machine.observe(declaration, value);
		}

		machine.declare(declaration.name, value, frame.scope);

		if (scoping(declarationList) !== LET) {
			for (const name of bound(declaration.name)) {
				frame.scope.constants.add(name);
			}
		}

		if (scoping(declarationList) === USING) {
			using(machine, frame, value as Disposable | null | undefined);
		}
	} else {
		valueOrDefault(machine, undefined, declaration.initializer);
	}

	frame.phase += 1;
}

// Each pass of a `for` has its own copy of what its `let` declares, as a closure made in one pass keeps that pass's.
function nextPass(frame: Frame): void {
	const pass = new Scope(frame.scope.parent);

	for (const [name, value] of frame.scope.bindings) {
		pass.bindings.set(name, value);
	}

	for (const name of frame.scope.constants) {
		pass.constants.add(name);
	}

	frame.scope = pass;
}

// What a `try` finishes with once its `finally` has run: what was thrown or returned through it, or nothing, for a
// block that ran out. Its frame keeps it, and how many values were on the stack when it started.
type Completion = { "thrown": unknown } | { "returned": unknown } | undefined;

interface Trying { "depth": number; "completion"?: Completion }

// A `try`'s phases: running its block, about to run its catch, running its catch, running its finally.
const TRYING = 1;
const CATCHING = 2;
const IN_CATCH = 3;
const FINALLY = 4;

// A `try` its block or catch is leaving: its finally runs first, if it has one.
function finish(machine: Machine, frame: Frame, completion: Completion): void {
	const { finallyBlock } = frame.node as ts.TryStatement;

	if (finallyBlock === undefined) {
		machine.frames.pop();

		return;
	}

	(frame.value as Trying).completion = completion;
	frame.phase = FINALLY;
	machine.enter(finallyBlock);
}

// (a `for await`'s, as a break, a return or a throw leaves it)
const CLOSING = 4;
const RETURNING = 5;
const THROWING = 6;
// (a for…of whose generator ran in place for its next value, which is on the stack)
const NEXTED = 7;

// A return leaves every frame of its function, down to its body's, and its value is the call's. A `try` it leaves runs
// its finally first, and a `for await` it leaves awaits what its iterator's `return()` gives, and the return goes on
// from there.
export function returning(machine: Machine, value: unknown): void {
	for (let frame = machine.frames.at(-1); ; frame = machine.frames.at(-1)) {
		if (isTryStatement(frame.node) && frame.node.finallyBlock !== undefined && (frame.phase === TRYING || frame.phase === IN_CATCH)) {
			finish(machine, frame, { "returned": value });

			return;
		}

		if (closing(machine, frame, RETURNING, value)) {
			return;
		}

		dispose(frame);
		machine.frames.pop();

		if (isBody(frame.node)) {
			break;
		}
	}

	machine.values.push(value);
}

// Where each loop goes on to its next pass: a `for` to its incrementor, a `for…of` to its next value, a `while` to its
// condition, and a `do` to the condition after its body.
const NEXT_PASS = new Map([
	[ts.SyntaxKind.ForStatement, 4],
	[ts.SyntaxKind.ForOfStatement, 2],
	[ts.SyntaxKind.WhileStatement, 0],
	[ts.SyntaxKind.DoStatement, 1]
]);

// A `for await` left before its iterator's done awaits what the iterator's `return()` gives before it's left, as
// Node's does (AsyncIteratorClose). A return or a throw leaving it is kept on the stack while it waits, and goes on after.
// What `return()` throws is thrown in place of a break or a return, but a throw goes on as it was.
function closing(machine: Machine, frame: Frame, phase: number, completion?: unknown): boolean {
	if (!isForOfStatement(frame.node) || frame.node.awaitModifier === undefined || frame.disposables === undefined) {
		return false;
	}

	const { iterator } = frame;

	frame.disposables = undefined;

	let value: unknown;

	try {
		value = iterator.return?.();
	} catch (error) {
		if (phase !== THROWING) {
			throw error;
		}
	}

	frame.phase = phase;

	if (phase !== CLOSING) {
		machine.values.push(completion);
	}

	machine.awaiting = {
		"frame": frame,
		"value": value
	};

	return true;
}

// A `break` or `continue` leaves every frame inside its loop, a `switch` it's in included. A `continue` goes on to the
// loop's next pass, and a `break` leaves the loop too, so a `for…of` closes what it iterates, or leaves only the `switch`
// it's in, if that's nearer.
function leaving(machine: Machine, frame: Frame): void {
	const kind = isBreakStatement(frame.node)
		? "break"
		: "continue";

	if ((frame.node as ts.BreakOrContinueStatement).label !== undefined) {
		throw new NotYet(`A labeled ${kind} is not yet implemented.`);
	}

	for (let inner = machine.frames.at(-1); ; inner = machine.frames.at(-1)) {
		const next = NEXT_PASS.get(inner.node.kind);

		if (next !== undefined && kind === "continue") {
			inner.phase = next;

			return;
		}

		if (isTryStatement(inner.node) && inner.node.finallyBlock !== undefined) {
			throw new NotYet(`A ${kind} out of a try with a finally is not yet implemented.`);
		}

		if (next !== undefined && closing(machine, inner, CLOSING)) {
			return;
		}

		dispose(inner);
		machine.frames.pop();

		if (next !== undefined || (kind === "break" && isSwitchStatement(inner.node))) {
			return;
		}
	}
}

// What's thrown unwinds to the nearest `try` above `floor` (the frames a native call of the program's function runs on
// start there) whose block or catch is running: its catch takes it, or its finally runs first. What the frames above it
// held is dropped, and what they declared with `using` disposed of, as it is when nothing catches it. Whether one did.
export function caught(machine: Machine, error: unknown, floor: number): boolean {
	for (let index = machine.frames.length - 1; index >= floor; index -= 1) {
		const frame = machine.frames[index];

		// (a generator's that runs in place: what its body throws ends it, and goes on out to what resumed it)
		frame.generator?.task.reject(error);

		// (an async call's frame: what its function throws rejects its promise, and the call gives that)
		if (frame.async !== undefined) {
			machine.frames.length = index + 1;
			machine.values.length = frame.async.depth;
			frame.async.capability.reject(error);
			machine.leave(frame.async.capability.promise);

			return true;
		}

		if (closing(machine, frame, THROWING, error)) {
			machine.frames.length = index + 1;

			return true;
		}

		if (isTryStatement(frame.node) && (frame.phase === TRYING || (frame.phase === IN_CATCH && frame.node.finallyBlock !== undefined))) {
			machine.frames.length = index + 1;
			machine.values.length = (frame.value as Trying).depth;

			if (frame.phase === TRYING && frame.node.catchClause !== undefined) {
				(frame.value as Trying).completion = { "thrown": error };
				frame.phase = CATCHING;
			} else {
				finish(machine, frame, { "thrown": error });
			}

			return true;
		}

		dispose(frame);
	}

	return false;
}

// A for…of's next value. A generator of the program's that can run in place for it does, as its own next() does, and
// none is had yet: once it yields or ends, what it gave is on the stack, for phase NEXTED.
function syncNext(machine: Machine, frame: Frame): IteratorResult<unknown> | undefined {
	if (frame.phase === NEXTED) {
		frame.phase = 2;

		return closes(frame, machine.values.pop() as IteratorResult<unknown>);
	}

	const resumption = inPlace(Reflect.get(frame.iterator, "next"), frame.iterator, []);

	if (resumption === undefined) {
		return advance(frame);
	}

	frame.disposables = undefined;
	frame.phase = NEXTED;
	resumeInPlace(machine, frame.iterator, resumption);

	return undefined;
}

// What `for await` iterates: an async iterable's own iterator, or a sync one's, each of its values awaited.
function asyncIterator(iterable: Iterable<unknown> & AsyncIterable<unknown>): Iterator<unknown> {
	const own = iterable[Symbol.asyncIterator] as (() => AsyncIterator<unknown>) | undefined | null;

	if (own !== undefined && own !== null) {
		return Reflect.apply(own, iterable, []) as unknown as Iterator<unknown>;
	}

	const sync = iterable[Symbol.iterator]();

	return {
		"next": function() {
			const { value, done } = sync.next();

			return Promise.resolve(value).then((each) => ({ "value": each, "done": done })) as unknown as IteratorResult<unknown>;
		}
	};
}

// What `using` declared in a block, disposed of as the block is left, however it's left: the last declared first.
function dispose(frame: Frame): void {
	const { disposables = [] } = frame;

	frame.disposables = undefined;

	for (const disposable of disposables.toReversed()) {
		Reflect.apply(disposable[Symbol.dispose], disposable, []);
	}
}

const FOR_TESTING = 2;

// Phase 0 runs the initializer in the loop's own scope. Then each pass: phase 2 evaluates the condition, 3 runs the body
// where it holds, 4 the incrementor, and 5 drops the incrementor's value.
function forStatement(machine: Machine, frame: Frame): void {
	const { initializer, condition, incrementor, statement } = frame.node as ts.ForStatement;

	if (frame.phase === 0) {
		frame.scope = new Scope(frame.scope);
		frame.phase = 1;

		if (initializer !== undefined) {
			machine.enter(initializer);
		}
	} else if (frame.phase === 1) {
		if (initializer !== undefined && !isVariableDeclarationList(initializer)) {
			machine.values.pop();
		}

		nextPass(frame);
		frame.phase = FOR_TESTING;
	} else if (frame.phase === FOR_TESTING) {
		frame.phase = 3;

		if (condition === undefined) {
			machine.values.push(true);
		} else {
			machine.evaluate(condition);
		}
	} else if (frame.phase === 3) {
		if (!machine.values.pop()) {
			machine.frames.pop();

			return;
		}

		machine.statement(statement);
		frame.phase = 4;
	} else if (frame.phase === 4) {
		nextPass(frame);
		frame.phase = FOR_TESTING;

		if (incrementor !== undefined) {
			machine.evaluate(incrementor);
			frame.phase = 5;
		}
	} else {
		machine.values.pop();
		frame.phase = FOR_TESTING;
	}
}

// Where a `switch` is: the clause it's at, and once one has matched, the statement in it that runs next.
interface Switching { "discriminant": unknown; "clause": number; "statement": number }

const SWITCH_TESTING = 2;
const SWITCH_RUNNING = 4;

// Phase 0 binds what its clauses declare, in the one scope they share, and evaluates what it switches on. Phase 2
// evaluates the next case's value and 3 compares it, strictly, until one matches, or else goes to its default, if it has
// one. Phase 4 runs each statement from there on, falling through each clause after, until the switch ends or a `break`
// leaves it.
function switchStatement(machine: Machine, frame: Frame): void {
	const { expression, "caseBlock": { clauses } } = frame.node as ts.SwitchStatement;
	const switching = frame.value as Switching;

	if (frame.phase === 0) {
		frame.scope = new Scope(frame.scope);
		hoist(machine, clauses.flatMap((clause) => clause.statements), frame.scope);
		machine.evaluate(expression);
		frame.phase = 1;
	} else if (frame.phase === 1) {
		frame.value = {
			"discriminant": machine.values.pop(),
			"clause": 0,
			"statement": 0
		} satisfies Switching;
		frame.phase = SWITCH_TESTING;
	} else if (frame.phase === SWITCH_TESTING) {
		const next = clauses.findIndex((clause, index) => index >= switching.clause && isCaseClause(clause));

		switching.clause = next === -1
			? clauses.findIndex(isDefaultClause)
			: next;
		frame.phase = next === -1
			? SWITCH_RUNNING
			: 3;

		if (next !== -1) {
			machine.evaluate((clauses[next] as ts.CaseClause).expression);
		}
	} else if (frame.phase === 3) {
		if (machine.values.pop() === switching.discriminant) {
			frame.phase = SWITCH_RUNNING;
		} else {
			switching.clause += 1;
			frame.phase = SWITCH_TESTING;
		}
	} else if (clauses[switching.clause] === undefined) {
		dispose(frame);
		machine.frames.pop();
	} else if (switching.statement < clauses[switching.clause].statements.length) {
		machine.statement(clauses[switching.clause].statements[switching.statement]);
		switching.statement += 1;
	} else {
		switching.clause += 1;
		switching.statement = 0;
	}
}

export const STATEMENTS: [ts.SyntaxKind, Handler][] = [
	// Phase 0 links the module: its functions are declared and its imports bound before any statement runs, and the files
	// it imports run first, each once: a module that had already started when its frame is reached (queued by one
	// importer, then started above another that ran first) leaves. Then one phase per statement.
	[
		ts.SyntaxKind.SourceFile,
		function(machine, frame) {
			const { statements } = frame.node as ts.SourceFile;

			if (frame.phase === 0 && machine.modules.get((frame.node as ts.SourceFile).fileName).linked) {
				machine.frames.pop();

				return;
			}

			if (frame.phase === 0) {
				machine.modules.get((frame.node as ts.SourceFile).fileName).linked = true;
				machine.link(frame.node as ts.SourceFile, frame.scope);
				frame.phase = 1;

				return;
			}

			if (frame.phase - 1 < statements.length) {
				machine.statement(statements[frame.phase - 1]);
				frame.phase += 1;
			} else {
				dispose(frame);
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
	// as `const` and `let` are per iteration, and runs the body in it. `for await` awaits each next value, as an await
	// does: phase 2 asks for it and the task stops there, and phase 3 has what it settled to.
	[
		ts.SyntaxKind.ForOfStatement,
		function(machine, frame) {
			const { awaitModifier, initializer, expression, statement } = frame.node as ts.ForOfStatement;

			if (!isVariableDeclarationList(initializer)) {
				throw notYet(initializer);
			}

			lexical(initializer);

			if (scoping(initializer) === USING) {
				throw new NotYet("using in a for…of is not yet implemented.");
			}

			if (frame.phase === 0) {
				machine.evaluate(expression);
				frame.phase = 1;

				return;
			}

			if (frame.phase === CLOSING || frame.phase === RETURNING || frame.phase === THROWING) {
				const settled = frame.value as Settled;
				const completion = frame.phase === CLOSING
					? undefined
					: machine.values.pop();

				if (frame.phase === THROWING) {
					throw completion;
				}

				if ("thrown" in settled) {
					throw settled.thrown;
				}

				if (frame.phase === RETURNING) {
					returning(machine, completion);
				} else {
					machine.frames.pop();
				}

				return;
			}

			if (frame.phase === 1) {
				const iterable = machine.values.pop() as Iterable<unknown> & AsyncIterable<unknown>;

				frame.iterator = awaitModifier === undefined
					? iteratorOf(iterable)
					: asyncIterator(iterable);
				frame.phase = 2;
			}

			let next: IteratorResult<unknown> | undefined;

			if (awaitModifier === undefined) {
				next = syncNext(machine, frame);
			} else if (frame.phase === 2) {
				machine.awaiting = {
					"frame": frame,
					"value": frame.iterator.next()
				};
				frame.phase = 3;

				return;
			} else if ("thrown" in (frame.value as Settled)) {
				throw (frame.value as { "thrown": unknown }).thrown;
			} else {
				const { iterator } = frame;

				next = (frame.value as { "value": IteratorResult<unknown> }).value;
				frame.phase = 2;
				// (closed if it's left early: one whose next() threw isn't)
				frame.disposables = next.done === true
					? undefined
					: [
							{
								[Symbol.dispose]: function() {
									void Promise.resolve(iterator.return?.()).catch(() => undefined);
								}
							}
						];
			}

			if (next === undefined) {
				return;
			}

			if (next.done === true) {
				machine.frames.pop();

				return;
			}

			const scope = new Scope(frame.scope);

			machine.statement(statement, scope);
			machine.declare(initializer.declarations[0].name, next.value, scope);
		}
	],
	[ts.SyntaxKind.VariableStatement, declarations],
	[ts.SyntaxKind.VariableDeclarationList, declarations],
	[ts.SyntaxKind.ForStatement, forStatement],
	// Phase 0 evaluates the condition, and phase 1 runs the body where it holds.
	[
		ts.SyntaxKind.WhileStatement,
		function(machine, frame) {
			const { expression, statement } = frame.node as ts.WhileStatement;

			if (frame.phase === 0) {
				machine.evaluate(expression);
				frame.phase = 1;
			} else if (machine.values.pop()) {
				machine.statement(statement);
				frame.phase = 0;
			} else {
				machine.frames.pop();
			}
		}
	],
	// Phase 0 runs the body, phase 1 evaluates the condition, and phase 2 runs the body again where it holds.
	[
		ts.SyntaxKind.DoStatement,
		function(machine, frame) {
			const { expression, statement } = frame.node as ts.DoStatement;

			if (frame.phase === 0) {
				machine.statement(statement);
				frame.phase = 1;
			} else if (frame.phase === 1) {
				machine.evaluate(expression);
				frame.phase = 2;
			} else if (machine.values.pop()) {
				frame.phase = 0;
			} else {
				machine.frames.pop();
			}
		}
	],
	[
		ts.SyntaxKind.ExpressionStatement,
		afterExpression(function(machine) {
			machine.frames.pop();
		})
	],
	// Phase 0 declares the block's functions, in a scope of its own unless it's a function's body, which has the call's, or it
	// binds nothing. Then one phase per statement. A function's body that runs out is a call that returns undefined.
	[
		ts.SyntaxKind.Block,
		function(machine, frame) {
			const block = frame.node as ts.Block;

			if (frame.phase === 0) {
				if (!isBody(block) && binds(block.statements)) {
					frame.scope = new Scope(frame.scope);
				}

				hoist(machine, block.statements, frame.scope);
			} else if (frame.phase - 1 < block.statements.length) {
				machine.statement(block.statements[frame.phase - 1]);
			} else if (isBody(block)) {
				dispose(frame);
				machine.leave(undefined);

				return;
			} else {
				dispose(frame);
				machine.frames.pop();

				return;
			}

			frame.phase += 1;
		}
	],
	// Phase 0 has what the call passed, or the default where that's undefined, and phase 1 declares it.
	[
		ts.SyntaxKind.Parameter,
		function(machine, frame) {
			const { name, initializer } = frame.node as ts.ParameterDeclaration;

			if (frame.phase === 0) {
				valueOrDefault(machine, frame.value, initializer);
			} else {
				machine.frames.pop();
				machine.declare(name, machine.values.pop(), frame.scope);

				return;
			}

			frame.phase = 1;
		}
	],
	[ts.SyntaxKind.ObjectBindingPattern, pattern],
	[ts.SyntaxKind.ArrayBindingPattern, pattern],
	// Phase 1 has the condition's value: the branch it picks replaces the `if`.
	[
		ts.SyntaxKind.IfStatement,
		function(machine, frame) {
			const { expression, thenStatement, elseStatement } = frame.node as ts.IfStatement;

			if (frame.phase === 0) {
				machine.evaluate(expression);
				frame.phase = 1;

				return;
			}

			const truthy = Boolean(machine.values.pop());
			const branch = truthy
				? thenStatement
				: elseStatement;

			machine.arm(frame.node, truthy
				? 0
				: 1);

			machine.frames.pop();

			if (branch !== undefined) {
				machine.statement(branch);
			}
		}
	],
	[
		ts.SyntaxKind.ReturnStatement,
		function(machine, frame) {
			const { expression } = frame.node as ts.ReturnStatement;

			if (frame.phase === 0 && expression !== undefined) {
				machine.evaluate(expression);
				frame.phase = 1;

				return;
			}

			if (expression === undefined) {
				returning(machine, undefined);

				return;
			}

			// (an async generator's awaits what it returns, there: what that throws, its catch can take)
			if (frame.phase === 1 && inAsyncGenerator(frame.node)) {
				machine.awaiting = {
					"frame": frame,
					"value": machine.values.pop()
				};
				frame.phase = 2;

				return;
			}

			if (frame.phase === 2 && "thrown" in (frame.value as Settled)) {
				throw (frame.value as { "thrown": unknown }).thrown;
			}

			const value = frame.phase === 2
				? (frame.value as { "value": unknown }).value
				: machine.values.pop();

			machine.observe(frame.node, value);
			returning(machine, value);
		}
	],
	[ts.SyntaxKind.BreakStatement, leaving],
	[ts.SyntaxKind.ContinueStatement, leaving],
	// Phase 0 runs the block. What it throws is caught (Machine.step) and its catch runs, in a scope of its own holding
	// what was thrown. Its finally runs as it's left, however it's left, and then it's left as it was going to be.
	[
		ts.SyntaxKind.TryStatement,
		function(machine, frame) {
			const { tryBlock, catchClause } = frame.node as ts.TryStatement;
			const trying = frame.value as Trying;

			if (frame.phase === 0) {
				frame.value = { "depth": machine.values.length } satisfies Trying;
				frame.phase = TRYING;
				machine.enter(tryBlock);
			} else if (frame.phase === CATCHING) {
				const scope = new Scope(frame.scope);

				frame.phase = IN_CATCH;
				machine.enter(catchClause.block, scope);

				if (catchClause.variableDeclaration !== undefined) {
					machine.declare(catchClause.variableDeclaration.name, (trying.completion as { "thrown": unknown }).thrown, scope);
				}
			} else if (frame.phase === FINALLY) {
				const { completion } = trying;

				if (completion === undefined) {
					machine.frames.pop();
				} else if ("thrown" in completion) {
					throw completion.thrown;
				} else {
					returning(machine, completion.returned);
				}
			} else {
				finish(machine, frame, undefined);
			}
		}
	],
	// What's thrown unwinds to the `try` that catches it (Machine.step), or ends the task.
	[
		ts.SyntaxKind.ThrowStatement,
		afterExpression(function(machine, frame, value) {
			throw value;
		})
	],
	// `export default` of an expression: its value is the module's binding named `default`.
	[
		ts.SyntaxKind.ExportAssignment,
		afterExpression(function(machine, frame, value) {
			frame.scope.bindings.set("default", value);
			machine.frames.pop();
		})
	],
	[ts.SyntaxKind.SwitchStatement, switchStatement]
];
