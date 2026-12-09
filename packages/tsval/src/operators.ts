import type { Scope } from "./bindings";
import type { PrivateName } from "./classes";
import type { Frame, Handler, Machine } from "./machine";
import ts from "typescript";
import { afterExpression, NotYet, notYet, nullish, property } from "./bindings";
import { privateName, readPrivate, writePrivate } from "./classes";
import { numeric, SHORT } from "./expressions";

// (read off TypeScript once: its exports are in dictionary mode, so each read is a lookup)
const { isElementAccessExpression, isIdentifier, isParenthesizedExpression, isPostfixUnaryExpression, isPrefixUnaryExpression, isPrivateIdentifier, isPropertyAccessExpression } = ts;
const { "Identifier": IDENTIFIER, "NumericLiteral": NUMERIC_LITERAL, "StringLiteral": STRING_LITERAL, "NoSubstitutionTemplateLiteral": TEMPLATE_LITERAL, "TrueKeyword": TRUE, "FalseKeyword": FALSE, "NullKeyword": NULL, "ParenthesizedExpression": PARENTHESIZED, "PrefixUnaryExpression": PREFIX, "PostfixUnaryExpression": POSTFIX, "BinaryExpression": BINARY_EXPRESSION, "EqualsToken": EQUALS, "PlusPlusToken": PLUS_PLUS, "MinusMinusToken": MINUS_MINUS, "FirstAssignment": FIRST_ASSIGNMENT, "LastAssignment": LAST_ASSIGNMENT, "QuestionQuestionToken": QUESTION_QUESTION, "SuperKeyword": SUPER_KEYWORD } = ts.SyntaxKind;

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

	if (isIdentifier(target)) {
		frame.value = { "name": target.text };
		frame.phase = WRITING;

		return true;
	}

	if (!isElementAccessExpression(target) && !isPropertyAccessExpression(target)) {
		throw notYet(target);
	}

	if (target.expression.kind === SUPER_KEYWORD) {
		throw new NotYet("Writing a super property, as super.name = value, is not yet implemented.");
	}

	if (frame.phase === 0) {
		machine.evaluate(target.expression);
		frame.phase = 1;

		return false;
	}

	if (frame.phase === 2) {
		(frame.value as Reference).key = machine.values.pop() as PropertyKey;
		frame.phase = WRITING;

		return true;
	}

	if (isPropertyAccessExpression(target)) {
		const object = machine.values.pop();

		frame.value = isPrivateIdentifier(target.name)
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
	machine.evaluate(target.argumentExpression);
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

	put(machine, object, key, value);
}

// A member's write: `object[key] = value`, which escapes a call that didn't make the object.
function put(machine: Machine, object: unknown, key: PropertyKey, value: unknown): void {
	if (isNullish(object)) {
		throw nullish(object as null | undefined, key, true);
	}

	machine.wrote(machine.bornOf(object), String(key));
	(object as Record<PropertyKey, unknown>)[key] = value;
}

// An object pattern's properties written to a member, `{ "seed": this.seed }`: each one's object is evaluated before
// it's written to.
function members(pattern: ts.ObjectLiteralExpression): ts.PropertyAccessExpression[] {
	return pattern.properties.flatMap((each) => (ts.isPropertyAssignment(each) && isPropertyAccessExpression(each.initializer) && isIdentifier(each.initializer.name)
		? [each.initializer]
		: []));
}

// What an object pattern's property takes from `value`, by name: `{ then }`'s `then`, `{ "fork": back }`'s `fork` into
// `back` or `{ "seed": this.seed }`'s `seed` into a member, and `{ ...rest }` the rest. Only names and members are
// targets yet, with no defaults.
function targets(pattern: ts.ObjectLiteralExpression, value: unknown): [string | ts.PropertyAccessExpression, unknown][] {
	const named = new Set<string>();

	return pattern.properties.map(function(each): [string | ts.PropertyAccessExpression, unknown] {
		if (ts.isShorthandPropertyAssignment(each) && each.objectAssignmentInitializer === undefined) {
			named.add(each.name.text);

			return [
				each.name.text,
				property(value, each.name.text)
			];
		}

		if (ts.isPropertyAssignment(each) && (isIdentifier(each.initializer) || members(pattern).includes(each.initializer as ts.PropertyAccessExpression)) && (isIdentifier(each.name) || ts.isStringLiteral(each.name) || ts.isNumericLiteral(each.name))) {
			named.add(each.name.text);

			return [
				isIdentifier(each.initializer)
					? each.initializer.text
					: each.initializer as ts.PropertyAccessExpression,
				property(value, each.name.text)
			];
		}

		if (ts.isSpreadAssignment(each) && isIdentifier(each.expression)) {
			return [
				each.expression.text,
				Object.fromEntries(Object.entries(value as object).filter(([key]) => !named.has(key)))
			];
		}

		throw notYet(each);
	});
}

// What an array pattern's elements take from `value`, in order, from its iterator: `[fn, receiver]`'s each the next
// value, a hole skipping one, and `[...rest]` the rest. An iterator left before its end is closed, as the language
// closes it. Only names are targets yet, with no defaults.
function taken(pattern: ts.ArrayLiteralExpression, value: unknown): [string, unknown][] {
	const iterator = (value as Iterable<unknown>)[Symbol.iterator]();
	let done = false;

	function next(): unknown {
		const step = done
			? undefined
			: iterator.next();

		done = step === undefined || step.done === true;

		return done
			? undefined
			: step.value;
	}

	const names = pattern.elements.flatMap(function(each): [string, unknown][] {
		if (ts.isSpreadElement(each) && isIdentifier(each.expression)) {
			const rest: unknown[] = [];

			for (let item = next(); !done; item = next()) {
				rest.push(item);
			}

			return [
				[
					each.expression.text,
					rest
				]
			];
		}

		const item = next();

		if (ts.isOmittedExpression(each)) {
			return [];
		}

		if (isIdentifier(each)) {
			return [
				[
					each.text,
					item
				]
			];
		}

		throw notYet(each);
	});

	if (!done) {
		iterator.return?.();
	}

	return names;
}

// A destructuring assignment, `({ then } = value)` or `[fn, receiver] = values`: the right side, then each member's
// object, one phase each, then each name or member assigned what it takes, and the expression is what it took apart.
function destructure(machine: Machine, frame: Frame): void {
	const { left, operatorToken, right } = frame.node as ts.BinaryExpression;

	if (operatorToken.kind !== EQUALS || (!ts.isObjectLiteralExpression(left) && !ts.isArrayLiteralExpression(left))) {
		throw notYet(left);
	}

	const written = ts.isObjectLiteralExpression(left)
		? members(left)
		: [];

	if (frame.phase === 0) {
		machine.evaluate(right);
	} else if (frame.phase <= written.length) {
		machine.evaluate(written[frame.phase - 1].expression);
	}

	if (frame.phase <= written.length) {
		frame.phase += 1;

		return;
	}

	const objects = machine.values.splice(machine.values.length - written.length);
	const value = machine.values.pop();

	if (isNullish(value)) {
		const shown = value === null
			? "null"
			: "undefined";

		throw new TypeError(`Cannot destructure '${shown}' as it is ${shown}.`);
	}

	for (const [target, each] of ts.isObjectLiteralExpression(left)
		? targets(left, value)
		: taken(left, value)) {
		if (typeof target === "string") {
			machine.assign(target, each, frame.scope);
		} else {
			put(machine, objects[written.indexOf(target)], target.name.text, each);
		}
	}

	machine.leave(value);
}

// An assignment: where it writes, then what: the right side, the right side with what's there for a compound one, or,
// for a logical one, the right side only where what's there doesn't decide it.
function assign(machine: Machine, frame: Frame): void {
	const { left, operatorToken, right } = frame.node as ts.BinaryExpression;
	const operator = operatorToken.kind;

	if (ts.isObjectLiteralExpression(left) || ts.isArrayLiteralExpression(left)) {
		destructure(machine, frame);

		return;
	}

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
		} else if (operator !== EQUALS) {
			throw notYet(operatorToken);
		}

		machine.evaluate(right);
		frame.phase = WRITING + 1;

		return;
	}

	let value = machine.values.pop();

	if (COMPOUND.has(operator)) {
		value = BINARY.get(COMPOUND.get(operator))(machine.values.pop(), value);
	}

	if (isIdentifier(left)) {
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
	const next = operator === PLUS_PLUS
		? old + 1
		: old - 1;

	write(machine, frame, next);
	machine.leave(isPrefixUnaryExpression(frame.node)
		? next
		: old);
}

// What's evaluated in its parent's step, with no frame of its own (Machine.evaluate): a name, a literal, and a tree of
// them under an operator that only computes, or that assigns to a name. A member, a call or a logical operator, which
// takes an arm (D-11), has frames, as does all else. By kind, 1 is always simple, and 2 is where what's under it says.
const SIMPLE_KINDS = new Uint8Array(ts.SyntaxKind.Count);

for (const kind of [
	IDENTIFIER,
	NUMERIC_LITERAL,
	STRING_LITERAL,
	TEMPLATE_LITERAL,
	TRUE,
	FALSE,
	NULL
]) {
	SIMPLE_KINDS[kind] = 1;
}

for (const kind of [
	PARENTHESIZED,
	PREFIX,
	POSTFIX,
	BINARY_EXPRESSION
]) {
	SIMPLE_KINDS[kind] = 2;
}

const SIMPLE = new WeakMap<ts.Node, boolean>();

function simpleTree(node: ts.Expression): boolean {
	if (isParenthesizedExpression(node)) {
		return simple(node.expression);
	}

	if (isPostfixUnaryExpression(node) || (isPrefixUnaryExpression(node) && (node.operator === PLUS_PLUS || node.operator === MINUS_MINUS))) {
		return isIdentifier(node.operand);
	}

	if (isPrefixUnaryExpression(node)) {
		return UNARY.has(node.operator) && simple(node.operand);
	}

	const { left, operatorToken, right } = node as ts.BinaryExpression;

	if (operatorToken.kind === EQUALS || COMPOUND.has(operatorToken.kind)) {
		return isIdentifier(left) && simple(right);
	}

	return BINARY.has(operatorToken.kind) && simple(left) && simple(right);
}

export function simple(node: ts.Expression): boolean {
	const kind = SIMPLE_KINDS[node.kind];

	if (kind !== 2) {
		return kind === 1;
	}

	let verdict = SIMPLE.get(node);

	if (verdict === undefined) {
		verdict = simpleTree(node);
		SIMPLE.set(node, verdict);
	}

	return verdict;
}

// A simple expression's value, worked out as its frames would have, in the same order, observed and written the same.
export function operand(machine: Machine, node: ts.Expression, scope: Scope): unknown {
	const { kind } = node;

	if (kind === IDENTIFIER) {
		return machine.lookup((node as ts.Identifier).text, scope);
	}

	if (kind === NUMERIC_LITERAL) {
		return numeric(node as ts.NumericLiteral);
	}

	if (kind === STRING_LITERAL || kind === TEMPLATE_LITERAL) {
		return (node as ts.StringLiteral).text;
	}

	if (kind === TRUE || kind === FALSE || kind === NULL) {
		return kind === NULL
			? null
			: kind === TRUE;
	}

	if (kind === PARENTHESIZED) {
		return operand(machine, (node as ts.ParenthesizedExpression).expression, scope);
	}

	return kind === BINARY_EXPRESSION
		? binary(machine, node as ts.BinaryExpression, scope)
		: unary(machine, node as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, scope);
}

function binary(machine: Machine, node: ts.BinaryExpression, scope: Scope): unknown {
	const { left, operatorToken, right } = node;
	const operator = operatorToken.kind;

	if (operator !== EQUALS && !COMPOUND.has(operator)) {
		const one = operand(machine, left, scope);

		return BINARY.get(operator)(one, operand(machine, right, scope));
	}

	const { text } = left as ts.Identifier;
	const current = operator === EQUALS
		? undefined
		: machine.lookup(text, scope);
	let value = operand(machine, right, scope);

	if (operator !== EQUALS) {
		value = BINARY.get(COMPOUND.get(operator))(current, value);
	}

	machine.observe(node, value);
	machine.assign(text, value, scope);

	return value;
}

function unary(machine: Machine, node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, scope: Scope): unknown {
	const { operator, "operand": of } = node;

	if (operator !== PLUS_PLUS && operator !== MINUS_MINUS) {
		return UNARY.get(operator)(operand(machine, of, scope));
	}

	const { text } = of as ts.Identifier;
	const old = Number(machine.lookup(text, scope));
	const next = operator === PLUS_PLUS
		? old + 1
		: old - 1;

	machine.assign(text, next, scope);

	return node.kind === PREFIX
		? next
		: old;
}

// (whether a delete's property is of nothing, at a nullish `?.` or past one in its chain)
function shortens(object: unknown, target: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean {
	return object === SHORT || ((object === undefined || object === null) && target.questionDotToken !== undefined);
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

			if (operator >= FIRST_ASSIGNMENT && operator <= LAST_ASSIGNMENT) {
				assign(machine, frame);
			} else if (ts.isPrivateIdentifier(left)) {
				// (`#name in object`: whether the object has the class's #name, which has no value of its own to evaluate)
				if (frame.phase === 0) {
					machine.evaluate(right);
					frame.phase = 1;
				} else {
					const object = machine.values.pop();

					if (object === null || (typeof object !== "object" && typeof object !== "function")) {
						throw new TypeError(`Cannot use 'in' operator to search for '${left.text}' in ${object as number}`);
					}

					machine.leave(privateName(frame.scope, left).values.has(object));
				}
			} else if (frame.phase === 0) {
				machine.evaluate(left);
				frame.phase = 1;
			} else if (frame.phase === 1 && decides !== undefined) {
				const value = machine.values.pop();

				if (operator === QUESTION_QUESTION) {
					machine.observe(frame.node, value);
				}

				if (decides(value)) {
					machine.arm(frame.node, 1);
					machine.leave(value);

					return;
				}

				machine.arm(frame.node, 0);
				machine.evaluate(right);
				frame.phase = 2;
			} else if (frame.phase === 1) {
				machine.evaluate(right);
				frame.phase = 2;
			} else if (decides !== undefined) {
				machine.leave(machine.values.pop());
			} else if (BINARY.has(operator)) {
				const other = machine.values.pop();

				machine.leave(BINARY.get(operator)(machine.values.pop(), other));
			} else {
				throw notYet(operatorToken);
			}
		}
	],
	[
		ts.SyntaxKind.PrefixUnaryExpression,
		function(machine, frame) {
			const { operator, operand } = frame.node as ts.PrefixUnaryExpression;

			if (operator === PLUS_PLUS || operator === MINUS_MINUS) {
				count(machine, frame);
			} else if (frame.phase === 0) {
				machine.evaluate(operand);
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
	],
	// `delete`: phase 0 evaluates the object a property is of, phase 1 an element's key, and the last removes it, which
	// is true, or throws where it can't be, as a module's strict code does. At a nullish `?.` it's true, and so it is for
	// what isn't a property, once that's evaluated.
	[
		ts.SyntaxKind.DeleteExpression,
		function(machine, frame) {
			let target: ts.Expression = (frame.node as ts.DeleteExpression).expression;

			while (isParenthesizedExpression(target) || ts.isNonNullExpression(target)) {
				target = target.expression;
			}

			if (!isPropertyAccessExpression(target) && !isElementAccessExpression(target)) {
				if (frame.phase === 0) {
					machine.evaluate(target);
					frame.phase = 1;
				} else {
					machine.values.pop();
					machine.leave(true);
				}

				return;
			}

			if (target.expression.kind === SUPER_KEYWORD) {
				throw notYet(target);
			}

			if (frame.phase === 0) {
				machine.evaluate(target.expression);
				frame.phase = 1;

				return;
			}

			if (frame.phase === 1 && shortens(machine.values.at(-1), target)) {
				machine.values.pop();
				machine.leave(true);

				return;
			}

			if (frame.phase === 1 && isElementAccessExpression(target)) {
				machine.evaluate(target.argumentExpression);
				frame.phase = 2;

				return;
			}

			const key = isElementAccessExpression(target)
				? machine.values.pop() as PropertyKey
				: (target.name as ts.Identifier).text;
			const object = machine.values.pop();

			if (object === undefined || object === null) {
				throw new TypeError("Cannot convert undefined or null to object");
			}

			if (!Reflect.deleteProperty(new Object(object), key)) {
				throw new TypeError(`Cannot delete property '${String(key)}' of ${Object.prototype.toString.call(object)}`);
			}

			machine.leave(true);
		}
	]
];
