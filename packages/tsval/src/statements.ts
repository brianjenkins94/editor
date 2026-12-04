import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { Class, hoist, lexical, notYet, property, Scope } from "./bindings";

function done(machine: Machine): void {
	machine.frames.pop();
}

function isBody(node: ts.Node): boolean {
	return ts.isFunctionLike(node.parent) && (node.parent as ts.FunctionLikeDeclaration).body === node;
}

// The key an object pattern's element reads: its property's name, or its own.
function keyOf(element: ts.BindingElement): string {
	const key = element.propertyName ?? element.name;

	if (!ts.isIdentifier(key) && !ts.isStringLiteral(key) && !ts.isNumericLiteral(key)) {
		throw notYet(key);
	}

	return key.text;
}

// What an element takes from what's taken apart: an array pattern's next value, an object pattern's property, or, for
// `...rest`, what's left.
function taken(frame: Frame, element: ts.BindingElement): unknown {
	const node = frame.node as ts.BindingPattern;

	if (ts.isArrayBindingPattern(node) && element.dotDotDotToken !== undefined) {
		const rest: unknown[] = [];

		for (let next = frame.iterator.next(); next.done !== true; next = frame.iterator.next()) {
			rest.push(next.value);
		}

		return rest;
	}

	if (ts.isArrayBindingPattern(node)) {
		const next = frame.iterator.next();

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

	if (ts.isArrayBindingPattern(node) && frame.phase === 0) {
		frame.iterator = (frame.value as Iterable<unknown>)[Symbol.iterator]();
	}

	if (element === undefined) {
		machine.frames.pop();
	} else if (ts.isOmittedExpression(element)) {
		frame.iterator.next();
		frame.phase += 2;
	} else if (frame.phase % 2 === 1) {
		frame.phase += 1;
		machine.declare(element.name, machine.values.pop(), frame.scope);
	} else {
		const value = taken(frame, element);

		if (value === undefined && element.initializer !== undefined) {
			machine.enter(element.initializer);
		} else {
			machine.values.push(value);
		}

		frame.phase += 1;
	}
}

// A `let` or `const` list, a statement's or a `for`'s: one phase evaluates a declaration's value, and the next declares
// it.
function declarations(machine: Machine, frame: Frame): void {
	const declarationList = ts.isVariableStatement(frame.node)
		? frame.node.declarationList
		: frame.node as ts.VariableDeclarationList;
	const declaration = declarationList.declarations[Math.floor(frame.phase / 2)];

	lexical(declarationList);

	if (declaration === undefined) {
		machine.frames.pop();

		return;
	}

	if (frame.phase % 2 === 1) {
		machine.declare(declaration.name, machine.values.pop(), frame.scope);
	} else if (declaration.initializer === undefined) {
		machine.values.push(undefined);
	} else {
		machine.enter(declaration.initializer);
	}

	frame.phase += 1;
}

// Each pass of a `for` has its own copy of what its `let` declares, as a closure made in one pass keeps that pass's.
function nextPass(frame: Frame): void {
	const pass = new Scope(frame.scope.parent);

	for (const [name, value] of frame.scope.bindings) {
		pass.bindings.set(name, value);
	}

	frame.scope = pass;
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
		if (initializer !== undefined && !ts.isVariableDeclarationList(initializer)) {
			machine.values.pop();
		}

		nextPass(frame);
		frame.phase = FOR_TESTING;
	} else if (frame.phase === FOR_TESTING) {
		frame.phase = 3;

		if (condition === undefined) {
			machine.values.push(true);
		} else {
			machine.enter(condition);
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
			machine.enter(incrementor);
			frame.phase = 5;
		}
	} else {
		machine.values.pop();
		frame.phase = FOR_TESTING;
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
				machine.enter(expression);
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
				machine.enter(expression);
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
	// Phase 0 has what the call passed, or the default where that's undefined, and phase 1 declares it.
	[
		ts.SyntaxKind.Parameter,
		function(machine, frame) {
			const { name, initializer } = frame.node as ts.ParameterDeclaration;

			if (frame.phase === 0 && frame.value === undefined && initializer !== undefined) {
				machine.enter(initializer);
			} else if (frame.phase === 0) {
				machine.values.push(frame.value);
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
	// What's thrown ends the run, as nothing catches it yet: `try` isn't built.
	[
		ts.SyntaxKind.ThrowStatement,
		function(machine, frame) {
			if (frame.phase === 0) {
				machine.enter((frame.node as ts.ThrowStatement).expression);
				frame.phase = 1;

				return;
			}

			throw machine.values.pop();
		}
	],
	// `export default` of an expression: its value is the module's binding named `default`.
	[
		ts.SyntaxKind.ExportAssignment,
		function(machine, frame) {
			if (frame.phase === 0) {
				machine.enter((frame.node as ts.ExportAssignment).expression);
				frame.phase = 1;
			} else {
				frame.scope.bindings.set("default", machine.values.pop());
				machine.frames.pop();
			}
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
	]
];
