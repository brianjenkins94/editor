import type { Scope, VM } from "@brianjenkins94/tsval";
import type { Snapshot, Step, ToWorker, Variable, WorkerEvent } from "./debug-adapter";
import { createVM, isGuestFunction, ts, typeTag } from "@brianjenkins94/tsval";

let vm: VM;

function send(event: WorkerEvent): void {
	postMessage(event);
}

function callDepth(): number {
	return vm.frames.filter((frame) => frame.kind === "call" || frame.kind === "construct").length;
}

function isExpressionBody(node: ts.Node | null): boolean {
	return node !== null && ts.isArrowFunction(node.parent) && node.parent.body === node;
}

function stepUntil(reached: (depth: number, from: number) => boolean): void {
	const from = callDepth();

	vm.step();
	vm.runUntil(() => vm.atBreakpoint() || (vm.atStatementBoundary() && reached(callDepth(), from)));
}

const steps: Record<Step, () => void> = {
	"continue": () => {
		vm.runToBreakpoint();
	},
	"next": () => {
		stepUntil((depth, from) => depth <= from);
	},
	"stepIn": () => {
		vm.step();
		vm.runUntil(() => vm.atBreakpoint() || vm.atStatementBoundary() || isExpressionBody(vm.currentNode));
	},
	"stepOut": () => {
		const from = callDepth();

		vm.step();
		vm.runUntil(() => vm.atBreakpoint() || callDepth() < from);
	}
};

function nameOf(declaration: ts.SignatureDeclaration): string {
	const name = declaration.name ?? (ts.isVariableDeclaration(declaration.parent)
		? declaration.parent.name
		: undefined);

	return name?.getText() ?? "(anonymous)";
}

function functionName(node: ts.Node): string {
	const enclosing = ts.findAncestor(node.parent, ts.isFunctionLike);

	return enclosing === undefined
		? "main"
		: nameOf(enclosing);
}

type Callable = (...args: never[]) => unknown;

function isObject(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}

function functionLabel(value: Callable): string {
	return isGuestFunction(value)
		? value.__tsval.name + "(" + value.__tsval.node.parameters.map((parameter) => parameter.getText()).join(", ") + ")"
		: value.name + "()";
}

function entriesOf(value: object): [string, unknown][] {
	return Object.entries(Object.getOwnPropertyDescriptors(value))
		.filter(([, descriptor]) => descriptor.enumerable === true && "value" in descriptor)
		.map(([key, descriptor]) => [key, descriptor.value]);
}

function properties(value: object): string {
	return "{" + entriesOf(value).map(([key, entry]) => key + ": " + summary(entry)).join(", ") + "}";
}

function summary(value: unknown): string {
	switch (typeTag(value)) {
		case "array":
			return "Array(" + (value as unknown[]).length + ")";

		case "object":
			return "{…}";

		case "function":
			return "ƒ";

		default:
			return isObject(value)
				? typeTag(value)
				: preview(value);
	}
}

function preview(value: unknown): string {
	switch (typeTag(value)) {
		case "string":
			return JSON.stringify(value);

		case "bigint":
			return String(value) + "n";

		case "function":
			return "ƒ " + functionLabel(value as Callable);

		case "array":
			return "(" + (value as unknown[]).length + ") [" + (value as unknown[]).map(summary).join(", ") + "]";

		case "object":
			return properties(value as object);

		default:
			return isObject(value)
				? typeTag(value) + " " + properties(value)
				: String(value);
	}
}

let expansions: (() => Variable[])[] = [];

function expansion(children: () => Variable[]): number {
	return expansions.push(children);
}

function variable(name: string, value: unknown): Variable {
	return {
		"name": name,
		"value": preview(value),
		"type": typeTag(value),
		"variablesReference": isObject(value)
			? expansion(() => entriesOf(value).map(([key, entry]) => variable(key, entry)))
			: 0
	};
}

function bindingsOf(levels: Scope[]): Variable[] {
	const seen = new Set<string>();
	const rows: Variable[] = [];

	for (const level of levels) {
		for (const [name, binding] of level.bindings) {
			if (!seen.has(name)) {
				seen.add(name);
				rows.push(binding.initialized
					? variable(name, binding.value)
					: {
							"name": name,
							"value": "<uninitialized>",
							"type": "undefined",
							"variablesReference": 0
						});
			}
		}
	}

	return rows;
}

function scopesOf(scope: Scope): { "name": string; "reference": number }[] {
	const levels: Scope[] = [];

	for (let level: Scope | undefined = scope; level !== undefined; level = level.parent) {
		levels.push(level);
	}

	const boundary = levels.findIndex((level) => level.isolated) + 1 || levels.length;

	return [
		{
			"name": "Local",
			"levels": levels.slice(0, boundary)
		},
		{
			"name": "Closure",
			"levels": levels.slice(boundary)
		}
	]
		.filter((group) => group.levels.some((level) => level.bindings.size > 0))
		.map((group) => ({
			"name": group.name,
			"reference": expansion(() => bindingsOf(group.levels))
		}));
}

function snapshot(): Snapshot {
	const stops = [
		{ "node": vm.currentNode, "scope": vm.top.scope },
		...vm.frames
			.map((frame, index) => ({ "frame": frame, "index": index }))
			.filter(({ frame, index }) => index > 0 && (frame.kind === "call" || frame.kind === "construct"))
			.map(({ index }) => vm.frames.slice(0, index).findLast((frame) => frame.kind === undefined))
			.reverse()
	];

	expansions = [];

	return stops.map(function(stop) {
		const at = vm.location(stop.node);

		return {
			"name": functionName(stop.node),
			"line": at.line + 1,
			"column": at.character + 1,
			"scopes": scopesOf(stop.scope)
		};
	});
}

function stopped(): WorkerEvent {
	return vm.finished
		? { "type": "terminated" }
		: {
				"type": "stopped",
				"snapshot": snapshot()
			};
}

globalThis.addEventListener("message", function(event: MessageEvent<ToWorker>) {
	switch (event.data.type) {
		case "launch": {
			const print = (...values: unknown[]) => {
				send({
					"type": "output",
					"text": values.map((value) => (typeof value === "string"
						? value
						: preview(value))).join(" ") + "\n"
				});
			};

			vm = createVM(event.data.source, {
				"globals": {
					"console": { "log": print }
				}
			}).vm;
			vm.addBreakpointsByLine(...event.data.lines);
			steps.continue();
			send(stopped());
			break;
		}

		case "step":
			steps[event.data.step]();
			send(stopped());
			break;

		case "variables":
			send({
				"type": "variables",
				"seq": event.data.seq,
				"variables": expansions[event.data.reference - 1]()
			});
			break;

		default:
			throw new Error("Not yet implemented.");
	}
});
