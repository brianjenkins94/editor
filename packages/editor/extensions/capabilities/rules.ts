import type { Comparison, Compound, Predicate, Rule, Schema } from "@brianjenkins94/util/silo/policy";
import { isEntry } from "@brianjenkins94/util/env";
import { ACTIONS, actionSchema, argumentSchema, OPERATORS, TARGETS } from "@brianjenkins94/util/silo/policy";

const isCompound = (predicate: Predicate): predicate is Compound => "predicates" in predicate;

// Arguments as a command line: each as typed, quoted when it has to be.
export function joinCommandLine(args: unknown[]): string {
	return args.map((arg) => (typeof arg === "string" && arg !== "" && !/[\s"']/u.test(arg)
		? arg
		: JSON.stringify(typeof arg === "string"
				? arg
				: JSON.stringify(arg)))).join(" ");
}

// (a keyword a bracket after it keeps its space from: `if (`, `return [`)
const SPACED = /(?:^|[^\w$])(?:if|for|while|switch|catch|with|return|typeof|await|yield|of|in|case|throw|new|void|delete)$/u;

// (whether `atom` goes right after `text`, no space: a closing mark, after an opening one, or a call's or index's bracket)
const attaches = (text: string, atom: string): boolean => text === "" || /^[;,.)\]}]/u.test(atom) || /[([{.]$/u.test(text) || (/^[([]/u.test(atom) && /[\w$)\]]$/u.test(text) && !SPACED.test(text));

// A place in the code, a span reference's file and tokens, as words: "tax.js: const rate = rates[country] ?? 0;".
function sayPlace(value: unknown): string {
	const { file, shape } = (value ?? {}) as { "file"?: string; "shape"?: { "atoms"?: string[] } };
	const code = (shape?.atoms ?? []).reduce((text, atom) => (attaches(text, atom)
		? text + atom
		: `${text} ${atom}`), "");

	return `${file ?? "?"}: ${code.length > 60
		? `${code.slice(0, 59)}…`
		: code}`;
}

// A value as a sentence says it: a command line as typed, a list's items, a string as is.
function sayValue(schema: Schema | undefined, value: unknown): string {
	const object = typeof schema === "object"
		? schema
		: {};

	if (object["format"] === "span") {
		return sayPlace(value);
	}

	if (!Array.isArray(value)) {
		return typeof value === "string"
			? value
			: JSON.stringify(value);
	}

	if (object["format"] === "command-line") {
		return joinCommandLine(value);
	}

	const items = object["items"] as Schema | undefined;

	return value.map((each) => sayValue(items, each)).join(typeof items === "object" && items["type"] === "array"
		? " · "
		: ", ");
}

function sayWhen(predicate: Predicate, nested: boolean): string {
	if (!isCompound(predicate)) {
		const schema = argumentSchema(predicate.target_id, predicate.operator_id);

		return [
			TARGETS[predicate.target_id]?.label ?? predicate.target_id,
			OPERATORS[predicate.operator_id]?.label ?? predicate.operator_id,
			...schema === undefined
				? []
				: [
						sayValue(schema, predicate.argument)
					]
		].join(" ");
	}

	const parts = predicate.predicates.map((each) => sayWhen(each, true));

	if (parts.length === 0) {
		return predicate.logicalType_id === "any"
			? "never"
			: "always";
	}

	if (predicate.logicalType_id === "none") {
		return `not (${parts.join(" or ")})`;
	}

	const said = parts.join(predicate.logicalType_id === "any"
		? " or "
		: " and ");

	return nested && parts.length > 1
		? `(${said})`
		: said;
}

// A rule as a sentence, in silo's catalog's words: "capability is fs:write and resource matches /workspace/** → allow",
// above each rule in its file and on the call it decides (F-63).
export function describeRule(rule: Rule): string {
	const actions = rule.then.map((action) => {
		const schema = actionSchema(action.action_id, action.target_id);

		return [
			ACTIONS[action.action_id]?.label ?? action.action_id,
			...action.target_id === undefined
				? []
				: [TARGETS[action.target_id]?.label ?? action.target_id],
			...schema === undefined
				? []
				: [
						sayValue(schema, action.argument)
					]
		].join(" ");
	});

	return `${sayWhen(rule.when, false)} → ${actions.join(", then ")}`;
}

export interface Scope { "label": string; "when": Compound }

// (what's wider than a resource, as globs: each folder a path is in, an address's site, every run of a command's program)
function wider(resource: string): string[] {
	if (resource.startsWith("/")) {
		const folders = resource.split("/").slice(1, -1);

		return folders.map((_, at) => `/${folders.slice(0, folders.length - at).join("/")}/**`);
	}

	if (/^[a-z][a-z\d+.-]*:\/\//iu.test(resource)) {
		return [`${new URL(resource).origin}/**`];
	}

	const [program, ...args] = resource.split(" ");

	return args.length === 0
		? []
		: [`${program} **`];
}

// What a rule about a call can cover, narrowest first: just what it reaches, what's wider, or every call of its kind
// (only that, where what it reaches isn't known).
export function scopesOf(capability: string, resource?: string): Scope[] {
	const about = (...rows: Comparison[]): Compound => ({
		"logicalType_id": "all",
		"predicates": [
			{ "target_id": "capability", "operator_id": "is", "argument": capability },
			...rows
		]
	});
	const every: Scope = {
		"label": `Every ${capability} call`,
		"when": about()
	};

	if (resource === undefined || resource === "") {
		return [every];
	}

	return [
		{
			"label": `Just ${resource}`,
			"when": about({ "target_id": "resource", "operator_id": "is", "argument": resource })
		},
		...wider(resource).map((glob) => ({
			"label": glob,
			"when": about({ "target_id": "resource", "operator_id": "matches", "argument": glob })
		})),
		every
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { ruleMatches } = await import("@brianjenkins94/util/silo/policy");
	const rule = (scope: Scope): Rule => ({
		"when": scope.when,
		"then": [
			{ "action_id": "allow" }
		]
	});
	const call = { "capability": "fs:write", "resource": "/workspace/out/report.txt" };
	const scopes = scopesOf(call.capability, call.resource);

	// Each scope's rule covers the call it was made from, and each covers more than the one before it.
	assert.deepEqual(scopes.map((scope) => ruleMatches(rule(scope), call)), scopes.map(() => true));
	assert.deepEqual(scopes.map((scope) => ruleMatches(rule(scope), { ...call, "resource": "/workspace/out/other.txt" })), [
		false,
		...scopes.slice(1).map(() => true)
	]);
	assert.equal(ruleMatches(rule(scopes.at(-2)), { ...call, "resource": "/elsewhere/x" }), false);
	assert.equal(ruleMatches(rule(scopes.at(-1)), { ...call, "resource": "/elsewhere/x" }), true);
	assert.equal(ruleMatches(rule(scopes.at(-1)), { ...call, "capability": "fs:read" }), false);

	// A site's calls, for an address.
	assert.equal(ruleMatches(rule(scopesOf("net", "https://example.com/a")[1]), { "capability": "net", "resource": "https://example.com/b" }), true);
}
