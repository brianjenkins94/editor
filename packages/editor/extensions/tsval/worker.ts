import type { Scope, VM } from "@brianjenkins94/tsval";
import type { Snapshot, Step, ToWorker, Variable, WorkerEvent } from "./debug-adapter";
import { createVM, ts } from "@brianjenkins94/tsval";

let vm: VM;

function send(event: WorkerEvent): void {
	postMessage(event);
}

function callDepth(): number {
	return vm.frames.filter((frame) => frame.kind === "call" || frame.kind === "construct").length;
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
		vm.stepStatement();
	},
	"stepOut": () => {
		stepUntil((depth, from) => depth < from);
	}
};

function functionName(node: ts.Node): string {
	const enclosing = ts.findAncestor(node.parent, ts.isFunctionLike);

	return enclosing === undefined
		? "main"
		: enclosing.name?.getText() ?? "(anonymous)";
}

function format(value: unknown): string {
	return typeof value === "string"
		? JSON.stringify(value)
		: String(value);
}

function localsOf(scope: Scope): Variable[] {
	const seen = new Set<string>();
	const rows: Variable[] = [];

	for (let level: Scope | undefined = scope; level !== undefined; level = level.parent) {
		for (const [name, binding] of level.bindings) {
			if (!seen.has(name)) {
				seen.add(name);
				rows.push({
					"name": name,
					"value": binding.initialized
						? format(binding.value)
						: "<uninitialized>",
					"type": typeof binding.value,
					"variablesReference": 0
				});
			}
		}
	}

	return rows;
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

	return stops.map(function(stop) {
		const at = vm.location(stop.node);

		return {
			"name": functionName(stop.node),
			"line": at.line + 1,
			"column": at.character + 1,
			"variables": localsOf(stop.scope)
		};
	});
}

globalThis.addEventListener("message", function(event: MessageEvent<ToWorker>) {
	if (event.data.type === "launch") {
		const print = (...values: unknown[]) => {
			send({ "type": "output", "text": values.map(String).join(" ") + "\n" });
		};

		vm = createVM(event.data.source, {
			"globals": {
				"console": { "log": print }
			}
		}).vm;
		vm.addBreakpointsByLine(...event.data.lines);
		steps.continue();
	} else {
		steps[event.data.step]();
	}

	send(vm.finished
		? { "type": "terminated" }
		: {
				"type": "stopped",
				"snapshot": snapshot()
			});
});
