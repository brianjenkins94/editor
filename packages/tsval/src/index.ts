import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

export interface RunOptions { "globals"?: Record<string, unknown> }

// The lines its statements start on (from 0, as TypeScript counts them), and what it threw, if it did.
export interface Run { "ran": number[]; "error"?: unknown }

interface Frame { "node": ts.Node; "phase": number }

type Handler = (machine: Machine, frame: Frame) => void;

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

function notYet(node: ts.Node) {
	return new Error(KIND_NAMES.get(node.kind) + " is not yet implemented.");
}

// What the editor's coverage counts (almostnode's instrument.ts): a statement that runs, not a declaration made before them.
function counted(node: ts.Statement) {
	return node.kind >= ts.SyntaxKind.FirstStatement && node.kind <= ts.SyntaxKind.LastStatement && !(ts.isVariableStatement(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword));
}

class Closure {
	public readonly declaration: ts.FunctionDeclaration;

	public constructor(declaration: ts.FunctionDeclaration) {
		this.declaration = declaration;
	}
}

const HANDLERS = new Map<ts.SyntaxKind, Handler>([
	[
		ts.SyntaxKind.SourceFile,
		function(machine, frame) {
			const { statements } = frame.node as ts.SourceFile;

			// A function is declared before any statement runs, so one can call it from above.
			if (frame.phase === 0) {
				for (const statement of statements) {
					if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
						machine.bindings.set(statement.name.text, new Closure(statement));
					}
				}
			}

			if (frame.phase < statements.length) {
				machine.statement(statements[frame.phase]);
				frame.phase += 1;
			} else {
				machine.frames.pop();
			}
		}
	],
	[
		ts.SyntaxKind.VariableStatement,
		function(machine, frame) {
			const { declarationList } = frame.node as ts.VariableStatement;
			const declaration = declarationList.declarations[Math.floor(frame.phase / 2)];

			if ((declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
				throw new Error("var is not yet implemented.");
			}

			if (declaration === undefined) {
				machine.frames.pop();

				return;
			}

			if (!ts.isIdentifier(declaration.name)) {
				throw notYet(declaration.name);
			}

			if (frame.phase % 2 === 1) {
				machine.bindings.set(declaration.name.text, machine.values.pop());
			} else if (declaration.initializer === undefined) {
				machine.values.push(undefined);
			} else {
				machine.enter(declaration.initializer);
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.FunctionDeclaration,
		function(machine) {
			machine.frames.pop();
		}
	],
	[
		ts.SyntaxKind.InterfaceDeclaration,
		function(machine) {
			machine.frames.pop();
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
	// The callee's object is kept as its `this`: phase 0 evaluates it, 1 reads the method, then one phase per argument.
	[
		ts.SyntaxKind.CallExpression,
		function(machine, frame) {
			const { "expression": callee, "arguments": args } = frame.node as ts.CallExpression;
			const method = ts.isPropertyAccessExpression(callee)
				? callee
				: undefined;

			if (frame.phase === 0) {
				machine.enter(method?.expression ?? callee);
			} else if (frame.phase === 1) {
				const value = machine.values.pop();

				machine.values.push(...method === undefined
					? [undefined, value]
					: [value, (value as Record<string, unknown>)[method.name.text]]);
			} else if (frame.phase - 2 < args.length) {
				machine.enter(args[frame.phase - 2]);
			} else {
				const values = machine.values.splice(machine.values.length - args.length);
				const [receiver, fn] = machine.values.splice(-2);

				if (fn instanceof Closure) {
					throw new TypeError("Calling a function the program declares is not yet implemented.");
				}

				machine.frames.pop();
				machine.values.push(Reflect.apply(fn as (...values: unknown[]) => unknown, receiver, values));

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.Identifier,
		function(machine, frame) {
			const name = (frame.node as ts.Identifier).text;

			if (!machine.declares(name)) {
				throw new ReferenceError(name + " is not defined");
			}

			machine.leave(machine.bindings.has(name)
				? machine.bindings.get(name)
				: machine.globals[name]);
		}
	],
	[
		ts.SyntaxKind.TypeOfExpression,
		function(machine, frame) {
			const { expression } = frame.node as ts.TypeOfExpression;

			// (a name nothing declares is "undefined" to `typeof`, where reading it throws)
			if (frame.phase === 0 && ts.isIdentifier(expression) && !machine.declares(expression.text)) {
				machine.leave("undefined");
			} else if (frame.phase === 0) {
				machine.enter(expression);
				frame.phase = 1;
			} else {
				const value = machine.values.pop();

				machine.leave(value instanceof Closure
					? "function"
					: typeof value);
			}
		}
	],
	// `&&` evaluates its right side only if its left is truthy: phase 1 has the left's value.
	[
		ts.SyntaxKind.BinaryExpression,
		function(machine, frame) {
			const { left, operatorToken, right } = frame.node as ts.BinaryExpression;
			const operator = operatorToken.kind;

			if (frame.phase === 0) {
				machine.enter(left);
			} else if (frame.phase === 1 && operator === ts.SyntaxKind.AmpersandAmpersandToken) {
				const value = machine.values.pop();

				if (!value) {
					machine.leave(value);

					return;
				}

				machine.enter(right);
			} else if (frame.phase === 1) {
				machine.enter(right);
			} else if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
				machine.leave(machine.values.pop());

				return;
			} else {
				const [one, other] = machine.values.splice(-2);

				if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
					machine.leave(one === other);
				} else if (operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
					machine.leave(one !== other);
				} else {
					throw notYet(operatorToken);
				}

				return;
			}

			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ConditionalExpression,
		function(machine, frame) {
			const { condition, whenTrue, whenFalse } = frame.node as ts.ConditionalExpression;

			if (frame.phase === 0) {
				machine.enter(condition);
			} else if (frame.phase === 1) {
				machine.enter(machine.values.pop()
					? whenTrue
					: whenFalse);
			} else {
				machine.leave(machine.values.pop());

				return;
			}

			frame.phase += 1;
		}
	],
	// One phase per property: each evaluates its value, and the next sets it.
	[
		ts.SyntaxKind.ObjectLiteralExpression,
		function(machine, frame) {
			const { properties } = frame.node as ts.ObjectLiteralExpression;

			if (frame.phase === 0) {
				machine.values.push({});
			} else {
				const property = properties[frame.phase - 1] as ts.PropertyAssignment;
				const value = machine.values.pop();
				const name = property.name as ts.StringLiteral | ts.Identifier;

				(machine.values.at(-1) as Record<string, unknown>)[name.text] = value;
			}

			const next = properties[frame.phase];

			if (next === undefined) {
				machine.leave(machine.values.pop());

				return;
			}

			if (!ts.isPropertyAssignment(next)) {
				throw notYet(next);
			}

			if (!ts.isStringLiteral(next.name) && !ts.isIdentifier(next.name)) {
				throw notYet(next.name);
			}

			machine.enter(next.initializer);
			frame.phase += 1;
		}
	],
	[
		ts.SyntaxKind.ArrayLiteralExpression,
		function(machine, frame) {
			const { elements } = frame.node as ts.ArrayLiteralExpression;

			if (frame.phase < elements.length) {
				if (ts.isSpreadElement(elements[frame.phase]) || ts.isOmittedExpression(elements[frame.phase])) {
					throw notYet(elements[frame.phase]);
				}

				machine.enter(elements[frame.phase]);
				frame.phase += 1;
			} else {
				machine.leave(machine.values.splice(machine.values.length - elements.length));
			}
		}
	],
	[
		ts.SyntaxKind.NumericLiteral,
		function(machine, frame) {
			machine.leave(Number((frame.node as ts.NumericLiteral).text));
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
		ts.SyntaxKind.RegularExpressionLiteral,
		function(machine, frame) {
			const { text } = frame.node as ts.RegularExpressionLiteral;
			const end = text.lastIndexOf("/");

			machine.frames.pop();
			machine.values.push(new RegExp(text.slice(1, end), text.slice(end + 1)));
		}
	],
	[
		ts.SyntaxKind.StringLiteral,
		function(machine, frame) {
			machine.frames.pop();
			machine.values.push((frame.node as ts.StringLiteral).text);
		}
	]
]);

class Machine {
	public readonly frames: Frame[] = [];
	public readonly values: unknown[] = [];
	public readonly globals: Record<string, unknown>;
	public readonly bindings = new Map<string, unknown>();
	public readonly ran = new Set<number>();

	public constructor(globals: Record<string, unknown>) {
		this.globals = globals;
	}

	public enter(node: ts.Node): void {
		this.frames.push({ "node": node, "phase": 0 });
	}

	public leave(value: unknown): void {
		this.frames.pop();
		this.values.push(value);
	}

	public declares(name: string): boolean {
		return this.bindings.has(name) || Object.hasOwn(this.globals, name);
	}

	public statement(node: ts.Statement): void {
		if (counted(node)) {
			this.ran.add(node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line);
		}

		this.enter(node);
	}

	public step(): void {
		const frame = this.frames.at(-1);
		const handler = HANDLERS.get(frame.node.kind);

		if (handler === undefined) {
			throw notYet(frame.node);
		}

		handler(this, frame);
	}
}

export function run(source: string, options: RunOptions = {}): Run {
	const machine = new Machine(options["globals"] ?? {});
	const ran = () => [...machine.ran].toSorted((one, other) => one - other);

	machine.enter(ts.createSourceFile("program.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));

	try {
		while (machine.frames.length > 0) {
			machine.step();
		}
	} catch (error) {
		return {
			"ran": ran(),
			"error": error
		};
	}

	return {
		"ran": ran()
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const logged: unknown[][] = [];
	const console = {
		"log": (...values: unknown[]) => logged.push(values)
	};

	assert.deepEqual(run("console.log(\"Hello from the editor.\");\n\nconsole.log(\"Goodbye.\");", {
		"globals": { "console": console }
	}), {
		"ran": [0, 2]
	});
	assert.deepEqual(logged, [
		["Hello from the editor."],
		["Goodbye."]
	]);

	// What ran before it threw still ran. (strict mode has no `with`, so it stays unbuilt)
	const { ran, error } = run("console.log(\"Hello from the editor.\");\nwith (Math) { PI; }", {
		"globals": { "console": console }
	});

	assert.deepEqual(ran, [0, 1]);
	assert.equal((error as Error).message, "WithStatement is not yet implemented.");

	// A module's declarations: a `const` binds what it's given, and only statements count as ran, as the editor's coverage
	// counts them, not a function or an interface.
	logged.length = 0;
	assert.deepEqual(run("const pattern = /^[a-z]+$/u;\n\nexport function virtualUrl() {}\n\ninterface VirtualPath {}\nconsole.log(pattern);", {
		"globals": { "console": console }
	}), {
		"ran": [0, 5]
	});
	assert.deepEqual(logged, [
		[/^[a-z]+$/u]
	]);

	// Settings as workbench/workspace.ts makes them: `typeof` a name nothing declares, `&&` stopping at its left (so
	// `window.matchMedia` is never read), a conditional, and object and array literals.
	logged.length = 0;
	assert.deepEqual(run([
		"const prefersDark = typeof window !== \"undefined\" && window.matchMedia(\"(prefers-color-scheme: dark)\").matches;",
		"console.log(prefersDark, { \"workbench.colorTheme\": prefersDark ? \"Default Dark+\" : \"Default Light+\", \"editor.fontSize\": 12, \"files.exclude\": { \"**/node_modules\": true } }, [{ \"key\": \"ctrl+d\" }]);"
	].join("\n"), {
		"globals": { "console": console }
	}), {
		"ran": [0, 1]
	});
	assert.deepEqual(logged, [
		[
			false,
			{
				"workbench.colorTheme": "Default Light+",
				"editor.fontSize": 12,
				"files.exclude": { "**/node_modules": true }
			},
			[
				{ "key": "ctrl+d" }
			]
		]
	]);
}
