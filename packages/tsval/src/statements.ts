import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { bind, Class, hoist, lexical, notYet, Scope } from "./bindings";

function done(machine: Machine): void {
	machine.frames.pop();
}

function isBody(node: ts.Node): boolean {
	return ts.isFunctionLike(node.parent) && (node.parent as ts.FunctionLikeDeclaration).body === node;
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
	]
];
