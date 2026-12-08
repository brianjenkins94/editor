import type { PrivateName } from "./classes";
import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { afterExpression, NotYet, notYet, nullish, property } from "./bindings";
import { privateName, readPrivate, writePrivate } from "./classes";

type Binary = (one: unknown, other: unknown) => unknown;

// Where an assignment, `++` or `--` writes: a name, or an object's property or #name, kept on its frame as `value`.
interface Reference { "name"?: string; "object"?: unknown; "key"?: PropertyKey; "private"?: PrivateName }

// The phase a frame writing to a reference is at once it has it: phases 0 to 2 evaluate its object and key.
const WRITING = 3;

// What a binary operator gives, from its two sides' values. (a class of the program's is a real constructor, so
// `instanceof` is the language's)
const BINARY = new Map<ts.SyntaxKind, Binary>([
	[
		ts.SyntaxKind.EqualsEqualsEqualsToken,
		(one, other) => one === other
	],
	[
		ts.SyntaxKind.ExclamationEqualsEqualsToken,
		(one, other) => one !== other
	],
	[
		ts.SyntaxKind.PlusToken,
		(one, other) => (one as string) + (other as string)
	],
	[
		ts.SyntaxKind.MinusToken,
		(one, other) => (one as number) - (other as number)
	],
	[
		ts.SyntaxKind.AsteriskToken,
		(one, other) => (one as number) * (other as number)
	],
	[
		ts.SyntaxKind.AsteriskAsteriskToken,
		(one, other) => (one as number) ** (other as number)
	],
	[
		ts.SyntaxKind.SlashToken,
		(one, other) => (one as number) / (other as number)
	],
	[
		ts.SyntaxKind.PercentToken,
		(one, other) => (one as number) % (other as number)
	],
	[
		ts.SyntaxKind.LessThanToken,
		(one, other) => (one as number) < (other as number)
	],
	[
		ts.SyntaxKind.GreaterThanToken,
		(one, other) => (one as number) > (other as number)
	],
	[
		ts.SyntaxKind.LessThanEqualsToken,
		(one, other) => (one as number) <= (other as number)
	],
	[
		ts.SyntaxKind.GreaterThanEqualsToken,
		(one, other) => (one as number) >= (other as number)
	],
	[
		ts.SyntaxKind.AmpersandToken,
		(one, other) => (one as number) & (other as number)
	],
	[
		ts.SyntaxKind.BarToken,
		(one, other) => (one as number) | (other as number)
	],
	[
		ts.SyntaxKind.CaretToken,
		(one, other) => (one as number) ^ (other as number)
	],
	[
		ts.SyntaxKind.LessThanLessThanToken,
		(one, other) => (one as number) << (other as number)
	],
	[
		ts.SyntaxKind.GreaterThanGreaterThanToken,
		(one, other) => (one as number) >> (other as number)
	],
	[
		ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
		(one, other) => (one as number) >>> (other as number)
	],
	[
		ts.SyntaxKind.InKeyword,
		(one, other) => (one as PropertyKey) in (other as object)
	],
	[
		ts.SyntaxKind.InstanceOfKeyword,
		(one, other) => one instanceof (other as abstract new (...values: never[]) => unknown)
	],
	[
		ts.SyntaxKind.CommaToken,
		(_one, other) => other
	]
]);

// A compound assignment's operator: `a += b` writes `a + b`.
const COMPOUND = new Map<ts.SyntaxKind, ts.SyntaxKind>([
	[ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.PlusToken],
	[ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.MinusToken],
	[ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.AsteriskToken],
	[ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.SlashToken],
	[ts.SyntaxKind.PercentEqualsToken, ts.SyntaxKind.PercentToken],
	[ts.SyntaxKind.AmpersandEqualsToken, ts.SyntaxKind.AmpersandToken],
	[ts.SyntaxKind.BarEqualsToken, ts.SyntaxKind.BarToken],
	[ts.SyntaxKind.CaretEqualsToken, ts.SyntaxKind.CaretToken],
	[ts.SyntaxKind.LessThanLessThanEqualsToken, ts.SyntaxKind.LessThanLessThanToken],
	[ts.SyntaxKind.GreaterThanGreaterThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanToken],
	[ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken, ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]
]);

function isNullish(value: unknown): boolean {
	return value === undefined || value === null;
}

// Whether a logical operator's left side decides it, without its right: a falsy one decides `&&`, a truthy one `||`,
// and one that isn't nullish `??`. So too their assignments: `a ||= b` writes only where `a` is falsy.
const LOGICAL = new Map<ts.SyntaxKind, (value: unknown) => boolean>([
	[
		ts.SyntaxKind.AmpersandAmpersandToken,
		(value) => !value
	],
	[
		ts.SyntaxKind.AmpersandAmpersandEqualsToken,
		(value) => !value
	],
	[ts.SyntaxKind.BarBarToken, Boolean],
	[ts.SyntaxKind.BarBarEqualsToken, Boolean],
	[
		ts.SyntaxKind.QuestionQuestionToken,
		(value) => !isNullish(value)
	],
	[
		ts.SyntaxKind.QuestionQuestionEqualsToken,
		(value) => !isNullish(value)
	]
]);

const UNARY = new Map<ts.SyntaxKind, (value: unknown) => unknown>([
	[
		ts.SyntaxKind.ExclamationToken,
		(value) => !value
	],
	[
		ts.SyntaxKind.MinusToken,
		(value) => -(value as number)
	],
	[
		ts.SyntaxKind.PlusToken,
		(value) => Number(value)
	],
	[
		ts.SyntaxKind.TildeToken,
		(value) => ~(value as number)
	]
]);

// Steps toward where the frame writes, and says whether it has it: a name at once, and a property once its object (and,
// for `a[b]`, its key) is evaluated.
function reference(machine: Machine, frame: Frame, target: ts.Expression): boolean {
	if (frame.phase >= WRITING) {
		return true;
	}

	if (ts.isIdentifier(target)) {
		frame.value = { "name": target.text };
		frame.phase = WRITING;

		return true;
	}

	if (!ts.isElementAccessExpression(target) && !ts.isPropertyAccessExpression(target)) {
		throw notYet(target);
	}

	if (target.expression.kind === ts.SyntaxKind.SuperKeyword) {
		throw new NotYet("Writing a super property, as super.name = value, is not yet implemented.");
	}

	if (frame.phase === 0) {
		machine.enter(target.expression);
		frame.phase = 1;

		return false;
	}

	if (frame.phase === 2) {
		(frame.value as Reference).key = machine.values.pop() as PropertyKey;
		frame.phase = WRITING;

		return true;
	}

	if (ts.isPropertyAccessExpression(target)) {
		const object = machine.values.pop();

		frame.value = ts.isPrivateIdentifier(target.name)
			? {
					"object": object,
					"private": privateName(frame.scope, target.name)
				}
			: {
					"object": object,
					"key": target.name.text
				};
		frame.phase = WRITING;

		return true;
	}

	frame.value = {
		"object": machine.values.pop()
	};
	machine.enter(target.argumentExpression);
	frame.phase = 2;

	return false;
}

function read(machine: Machine, frame: Frame): unknown {
	const { name, object, key, "private": hidden } = frame.value as Reference;

	if (hidden !== undefined) {
		return readPrivate(hidden, object);
	}

	return name === undefined
		? property(object, key)
		: machine.lookup(name, frame.scope);
}

function write(machine: Machine, frame: Frame, value: unknown): void {
	const { name, object, key, "private": hidden } = frame.value as Reference;

	if (name !== undefined) {
		machine.assign(name, value, frame.scope);

		return;
	}

	if (hidden !== undefined) {
		writePrivate(machine, hidden, object, value);

		return;
	}

	if (isNullish(object)) {
		throw nullish(object as null | undefined, key, true);
	}

	machine.wrote(machine.bornOf(object), String(key));
	(object as Record<PropertyKey, unknown>)[key] = value;
}

// An assignment: where it writes, then what: the right side, the right side with what's there for a compound one, or,
// for a logical one, the right side only where what's there doesn't decide it.
function assign(machine: Machine, frame: Frame): void {
	const { left, operatorToken, right } = frame.node as ts.BinaryExpression;
	const operator = operatorToken.kind;

	if (!reference(machine, frame, left)) {
		return;
	}

	if (frame.phase === WRITING) {
		const decides = LOGICAL.get(operator);

		if (decides !== undefined) {
			const current = read(machine, frame);

			if (decides(current)) {
				machine.leave(current);

				return;
			}
		} else if (COMPOUND.has(operator)) {
			machine.values.push(read(machine, frame));
		} else if (operator !== ts.SyntaxKind.EqualsToken) {
			throw notYet(operatorToken);
		}

		machine.enter(right);
		frame.phase = WRITING + 1;

		return;
	}

	let value = machine.values.pop();

	if (COMPOUND.has(operator)) {
		value = BINARY.get(COMPOUND.get(operator))(machine.values.pop(), value);
	}

	if (ts.isIdentifier(left)) {
		machine.observe(frame.node, value);
	}

	write(machine, frame, value);
	machine.leave(value);
}

// `++` and `--`: where they write, then the number that's there, one more or less. `++a` is the new number, and `a++`
// the old.
function count(machine: Machine, frame: Frame): void {
	const { operator, operand } = frame.node as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression;

	if (!reference(machine, frame, operand)) {
		return;
	}

	const old = Number(read(machine, frame));
	const next = operator === ts.SyntaxKind.PlusPlusToken
		? old + 1
		: old - 1;

	write(machine, frame, next);
	machine.leave(ts.isPrefixUnaryExpression(frame.node)
		? next
		: old);
}

export const OPERATORS: [ts.SyntaxKind, Handler][] = [
	// Phase 0 evaluates the left side, and phase 1 has its value: a logical operator's right side is evaluated only where
	// the left doesn't decide it.
	[
		ts.SyntaxKind.BinaryExpression,
		function(machine, frame) {
			const { left, operatorToken, right } = frame.node as ts.BinaryExpression;
			const operator = operatorToken.kind;
			const decides = LOGICAL.get(operator);

			if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
				assign(machine, frame);
			} else if (frame.phase === 0) {
				machine.enter(left);
				frame.phase = 1;
			} else if (frame.phase === 1 && decides !== undefined) {
				const value = machine.values.pop();

				if (operator === ts.SyntaxKind.QuestionQuestionToken) {
					machine.observe(frame.node, value);
				}

				if (decides(value)) {
					machine.arm(frame.node, 1);
					machine.leave(value);

					return;
				}

				machine.arm(frame.node, 0);
				machine.enter(right);
				frame.phase = 2;
			} else if (frame.phase === 1) {
				machine.enter(right);
				frame.phase = 2;
			} else if (decides !== undefined) {
				machine.leave(machine.values.pop());
			} else if (BINARY.has(operator)) {
				const [one, other] = machine.values.splice(-2);

				machine.leave(BINARY.get(operator)(one, other));
			} else {
				throw notYet(operatorToken);
			}
		}
	],
	[
		ts.SyntaxKind.PrefixUnaryExpression,
		function(machine, frame) {
			const { operator, operand } = frame.node as ts.PrefixUnaryExpression;

			if (operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken) {
				count(machine, frame);
			} else if (frame.phase === 0) {
				machine.enter(operand);
				frame.phase = 1;
			} else if (UNARY.has(operator)) {
				machine.leave(UNARY.get(operator)(machine.values.pop()));
			} else {
				throw notYet(frame.node);
			}
		}
	],
	[ts.SyntaxKind.PostfixUnaryExpression, count],
	[
		ts.SyntaxKind.VoidExpression,
		afterExpression(function(machine) {
			machine.leave(undefined);
		})
	]
];
