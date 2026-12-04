import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

export interface RunOptions { "globals"?: Record<string, unknown> }

// The lines its statements start on (from 0, as TypeScript counts them), and what it threw, if it did.
export interface Run { "ran": number[]; "error"?: unknown }

interface Frame { "node": ts.Node; "phase": number }

type Handler = (machine: Machine, frame: Frame) => void;

// WARN: SyntaxKind gives some numbers two names, a kind's own and a range marker's (`FirstStatement`): the marker's isn't the kind.
const KIND_NAMES = new Map(Object.entries(ts.SyntaxKind).filter(([name, kind]) => typeof kind === "number" && !/^(?:First|Last)/u.test(name)).map(([name, kind]) => [kind as ts.SyntaxKind, name]));

const HANDLERS = new Map<ts.SyntaxKind, Handler>([
	[
		ts.SyntaxKind.SourceFile,
		function(machine, frame) {
			const { statements } = frame.node as ts.SourceFile;

			if (frame.phase < statements.length) {
				machine.statement(statements[frame.phase]);
				frame.phase += 1;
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

			if (!Object.hasOwn(machine.globals, name)) {
				throw new ReferenceError(name + " is not defined");
			}

			machine.frames.pop();
			machine.values.push(machine.globals[name]);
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
	public readonly ran = new Set<number>();

	public constructor(globals: Record<string, unknown>) {
		this.globals = globals;
	}

	public enter(node: ts.Node): void {
		this.frames.push({ "node": node, "phase": 0 });
	}

	public statement(node: ts.Statement): void {
		this.ran.add(node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line);
		this.enter(node);
	}

	public step(): void {
		const frame = this.frames.at(-1);
		const handler = HANDLERS.get(frame.node.kind);

		if (handler === undefined) {
			throw new Error(KIND_NAMES.get(frame.node.kind) + " is not yet implemented.");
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
}
