import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { Class, closure, CLOSURES, notYet, property } from "./bindings";

// What only wraps an expression: its value is the expression's. (a spread's too: what takes it spreads it)
function wrapped(machine: Machine, frame: Frame): void {
	if (frame.phase === 0) {
		machine.enter((frame.node as ts.ParenthesizedExpression | ts.AsExpression | ts.SpreadElement).expression);
		frame.phase = 1;
	} else {
		machine.leave(machine.values.pop());
	}
}

// An assignment evaluates where it writes (phases 0 and 1: an element's object and key), then what it writes.
function assign(machine: Machine, frame: Frame): void {
	const { left, operatorToken, right } = frame.node as ts.BinaryExpression;

	if (!ts.isElementAccessExpression(left)) {
		throw notYet(left);
	}

	const operator = operatorToken.kind;

	if (operator !== ts.SyntaxKind.EqualsToken && operator !== ts.SyntaxKind.QuestionQuestionEqualsToken) {
		throw notYet(operatorToken);
	}

	if (frame.phase === 0) {
		machine.enter(left.expression);
	} else if (frame.phase === 1) {
		machine.enter(left.argumentExpression);
	} else if (frame.phase === 2 && operator === ts.SyntaxKind.EqualsToken) {
		machine.enter(right);
	} else if (frame.phase === 2) {
		const [object, key] = machine.values.slice(-2) as [unknown, PropertyKey];
		const value = property(object, key);

		// (`??=` writes only where what's there is nullish, and is otherwise what's there)
		if (value !== undefined && value !== null) {
			machine.values.splice(-2);
			machine.leave(value);

			return;
		}

		machine.enter(right);
	} else {
		const value = machine.values.pop();
		const [object, key] = machine.values.splice(-2) as [Record<PropertyKey, unknown>, PropertyKey];

		object[key] = value;
		machine.leave(value);

		return;
	}

	frame.phase += 1;
}

// A call's arguments, off the values stack: one value each, and a spread's each of what it iterates.
function argumentsOf(machine: Machine, args: ts.NodeArray<ts.Expression>): unknown[] {
	const values = machine.values.splice(machine.values.length - args.length);

	return args.flatMap((arg, index) => (ts.isSpreadElement(arg)
		? [...values[index] as Iterable<unknown>]
		: [values[index]]));
}

// What `{ ...value }` copies: its own enumerable properties, each as its own property here.
function spread(object: object, value: unknown): void {
	if (value === undefined || value === null) {
		return;
	}

	const source = new Object(value) as Record<PropertyKey, unknown>;

	for (const key of Reflect.ownKeys(source)) {
		if (Object.prototype.propertyIsEnumerable.call(source, key)) {
			Object.defineProperty(object, key, {
				"value": source[key],
				"writable": true,
				"enumerable": true,
				"configurable": true
			});
		}
	}
}

export const EXPRESSIONS: [ts.SyntaxKind, Handler][] = [
	[
		ts.SyntaxKind.MetaProperty,
		function(machine, frame) {
			const node = frame.node as ts.MetaProperty;

			if (node.keywordToken !== ts.SyntaxKind.ImportKeyword) {
				throw notYet(node);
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
				machine.enter(node.expression);
			} else if (frame.phase === 1) {
				const object = machine.values.at(-1);

				if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
					machine.values.pop();
					machine.leave(undefined);

					return;
				}

				machine.enter(node.argumentExpression);
			} else {
				const [object, key] = machine.values.splice(-2) as [unknown, PropertyKey];

				machine.leave(property(object, key));

				return;
			}

			frame.phase += 1;
		}
	],
	[ts.SyntaxKind.ParenthesizedExpression, wrapped],
	[ts.SyntaxKind.AsExpression, wrapped],
	[ts.SyntaxKind.SpreadElement, wrapped],
	// Phase 0 evaluates the constructor, then one phase per argument.
	[
		ts.SyntaxKind.NewExpression,
		function(machine, frame) {
			const { expression, "arguments": args = ts.factory.createNodeArray() } = frame.node as ts.NewExpression;

			if (frame.phase === 0) {
				machine.enter(expression);
			} else if (frame.phase - 1 < args.length) {
				machine.enter(args[frame.phase - 1]);
			} else {
				const values = argumentsOf(machine, args);
				const constructor = machine.values.pop();

				if (CLOSURES.has(constructor as object) || constructor instanceof Class) {
					throw new TypeError("Constructing a function or class of the program's own is not yet implemented.");
				}

				machine.leave(Reflect.construct(constructor as new (...values: unknown[]) => unknown, values));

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
					: [
							value,
							property(value, method.name.text)
						]);
			} else if (frame.phase - 2 < args.length) {
				machine.enter(args[frame.phase - 2]);
			} else {
				const values = argumentsOf(machine, args);
				const [receiver, fn] = machine.values.splice(-2);

				const own = CLOSURES.get(fn as object);

				if (own !== undefined) {
					machine.frames.pop();
					machine.call(own, values);
				} else {
					machine.leave(Reflect.apply(fn as (...values: unknown[]) => unknown, receiver, values));
				}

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
				machine.enter(node.expression);
				frame.phase = 1;

				return;
			}

			if (!ts.isIdentifier(node.name)) {
				throw notYet(node.name);
			}

			const object = machine.values.pop();

			if ((object === undefined || object === null) && node.questionDotToken !== undefined) {
				// (`a?.b.c` stops the whole chain at a nullish `a`)
				if (ts.isOptionalChain(node.parent) && (node.parent as ts.PropertyAccessExpression).expression === node) {
					throw new Error("An optional chain of more than one link is not yet implemented.");
				}

				machine.leave(undefined);

				return;
			}

			machine.leave(property(object, node.name.text));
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
			if (frame.phase === 0 && ts.isIdentifier(expression) && !machine.declares(expression.text, frame.scope)) {
				machine.leave("undefined");
			} else if (frame.phase === 0) {
				machine.enter(expression);
				frame.phase = 1;
			} else {
				const value = machine.values.pop();

				machine.leave(value instanceof Class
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

			if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
				assign(machine, frame);

				return;
			}

			const logical = operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken;

			if (frame.phase === 0) {
				machine.enter(left);
			} else if (frame.phase === 1 && logical) {
				const value = machine.values.pop();

				// (a falsy left decides `&&`, and a truthy one `||`)
				if (Boolean(value) === (operator === ts.SyntaxKind.BarBarToken)) {
					machine.leave(value);

					return;
				}

				machine.enter(right);
			} else if (frame.phase === 1) {
				machine.enter(right);
			} else if (logical) {
				machine.leave(machine.values.pop());

				return;
			} else {
				const [one, other] = machine.values.splice(-2);

				if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
					machine.leave(one === other);
				} else if (operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
					machine.leave(one !== other);
				} else if (operator === ts.SyntaxKind.PlusToken) {
					machine.leave((one as string) + (other as string));
				} else if (operator === ts.SyntaxKind.MinusToken) {
					machine.leave((one as number) - (other as number));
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
	// One phase per property: each evaluates its value (`{ name }` its name's), and the next puts it on the object, or,
	// for `...value`, each of its own properties.
	[
		ts.SyntaxKind.ObjectLiteralExpression,
		function(machine, frame) {
			const { properties } = frame.node as ts.ObjectLiteralExpression;

			if (frame.phase === 0) {
				machine.values.push({});
			} else {
				const done = properties[frame.phase - 1] as ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.SpreadAssignment;
				const value = machine.values.pop();
				const object = machine.values.at(-1) as Record<string, unknown>;

				if (ts.isSpreadAssignment(done)) {
					spread(object, value);
				} else {
					object[(done.name as ts.StringLiteral | ts.Identifier | ts.NumericLiteral).text] = value;
				}
			}

			const next = properties[frame.phase];

			if (next === undefined) {
				machine.leave(machine.values.pop());

				return;
			}

			if (ts.isSpreadAssignment(next)) {
				machine.enter(next.expression);
			} else if (ts.isShorthandPropertyAssignment(next) && next.objectAssignmentInitializer === undefined) {
				machine.enter(next.name);
			} else if (!ts.isPropertyAssignment(next)) {
				throw notYet(next);
			} else if (ts.isStringLiteral(next.name) || ts.isIdentifier(next.name) || ts.isNumericLiteral(next.name)) {
				machine.enter(next.initializer);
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
				if (ts.isOmittedExpression(elements[frame.phase])) {
					throw notYet(elements[frame.phase]);
				}

				machine.enter(elements[frame.phase]);
				frame.phase += 1;
			} else {
				machine.leave(argumentsOf(machine, elements));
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
				machine.enter(templateSpans[frame.phase].expression);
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
			machine.leave(Number((frame.node as ts.NumericLiteral).text.replaceAll("_", "")));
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
