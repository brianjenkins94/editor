import type ts from "typescript";
import type { Closure, Receiver } from "./bindings";
import type { Frame, Machine, Settled, Task } from "./machine";
import type { Capability } from "./promises";
import { capability } from "./promises";

// What a generator is resumed with, at the yield it stopped at: what `next` sends, what `throw` throws there, or what
// `return` returns from there, its finally blocks run on the way out.
export type Resumption = Settled | { "returned": unknown };

// A generator runs on stacks of its own, as an async call's task does, from its first `next` until it yields, and from
// that yield again at the next. An async one's requests queue, each settled in turn by the yield or the end it reaches.
interface Generator {
	"machine": Machine;
	// (its function's declaration, which the frame it runs above in place is of)
	"declaration": ts.Node;
	"task": Task;
	"async": boolean;
	"state": "suspended" | "running" | "done";
	// (the yield it's stopped at: none before it starts)
	"at": Frame | undefined;
	// (what its last run ended with, for a `next` to give or throw)
	"outcome": Settled | undefined;
	"queue": { "resumption": Resumption; "capability": Capability }[];
}

const GENERATORS = new WeakMap<object, Generator>();

// (the language's, off an empty generator function of each kind)
const GENERATOR_FUNCTION = Object.getPrototypeOf(function *() {
	// (empty)
}) as object;
const ASYNC_GENERATOR_FUNCTION = Object.getPrototypeOf(async function *() {
	// (empty)
}) as { "prototype": object };
const ITERATOR_PROTOTYPE = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object;
const ASYNC_ITERATOR_PROTOTYPE = Object.getPrototypeOf(ASYNC_GENERATOR_FUNCTION.prototype) as object;

function generatorNext(this: object, value: unknown) {
	return run(this, { "value": value });
}

function generatorReturn(this: object, value: unknown) {
	return run(this, { "returned": value });
}

function generatorThrow(this: object, thrown: unknown) {
	return run(this, { "thrown": thrown });
}

// (what each of a sync generator's methods resumes it with)
const RESUMPTIONS = new Map<unknown, (value: unknown) => Resumption>([
	[
		generatorNext,
		(value) => ({ "value": value })
	],
	[
		generatorReturn,
		(value) => ({ "returned": value })
	],
	[
		generatorThrow,
		(thrown) => ({ "thrown": thrown })
	]
]);

const SYNC = Object.create(ITERATOR_PROTOTYPE, {
	"next": method(generatorNext),
	"return": method(generatorReturn),
	"throw": method(generatorThrow),
	[Symbol.toStringTag]: { "value": "Generator", "configurable": true }
}) as object;

const ASYNC = Object.create(ASYNC_ITERATOR_PROTOTYPE, {
	"next": method(function(this: object, value: unknown) {
		return request(this, { "value": value });
	}),
	"return": method(function(this: object, value: unknown) {
		return request(this, { "returned": value });
	}),
	"throw": method(function(this: object, thrown: unknown) {
		return request(this, { "thrown": thrown });
	}),
	[Symbol.toStringTag]: { "value": "AsyncGenerator", "configurable": true }
}) as object;

export function isProgramGenerator(value: unknown): boolean {
	return typeof value === "object" && value !== null && GENERATORS.has(value);
}

// What one of a sync generator's methods, called by the program, resumes it with, if it can run in place: on the
// program's stacks, above a frame of its own, as an async call does, so a fork taken in its body keeps it (D-8). A yield
// takes its frames back off (Machine.yieldInPlace), and what its body returns or throws ends it there.
export function inPlace(fn: unknown, object: unknown, values: unknown[]): Resumption | undefined {
	const state = typeof object === "object" && object !== null
		? GENERATORS.get(object)
		: undefined;

	if (state === undefined || state.async || state.state !== "suspended") {
		return undefined;
	}

	const resumption = RESUMPTIONS.get(fn)?.(values[0]);

	return resumption !== undefined && runs(state, resumption)
		? resumption
		: undefined;
}

export function resumeInPlace(machine: Machine, object: object, resumption: Resumption): void {
	const state = GENERATORS.get(object);

	state.state = "running";

	if (state.at !== undefined) {
		state.at.value = resumption;
	}

	machine.enter(state.declaration);
	machine.frames.at(-1).generator = {
		"task": state.task,
		"depth": machine.values.length
	};
	machine.frames.push(...state.task.frames);
	machine.values.push(...state.task.values);
	state.task.frames = [];
	state.task.values = [];
}

// A generator function of the program's is one as the language's is: an instance of GeneratorFunction, whose `prototype`
// is what each generator it gives inherits from.
export function generatorFunction(fn: object, async: boolean): void {
	Object.setPrototypeOf(fn, async ? ASYNC_GENERATOR_FUNCTION : GENERATOR_FUNCTION);
	Object.defineProperty(fn, "prototype", {
		"value": Object.create(async ? ASYNC : SYNC),
		"writable": true
	});
}

function method(fn: (this: object, value: unknown) => unknown): PropertyDescriptor {
	return { "value": fn, "writable": true, "configurable": true };
}

// A generator function's call: its parameters are bound now, on the generator's own stacks, and its body runs from the
// first `next`. (what binding them throws, the call throws, and no generator is made)
export function generator(machine: Machine, fn: object, callee: Closure, values: unknown[], receiver: Receiver, async: boolean): object {
	const { prototype } = fn as { "prototype": unknown };
	const intrinsic = async ? ASYNC : SYNC;
	const object = Object.create(typeof prototype === "object" && prototype !== null
		? prototype
		: intrinsic) as object;
	const state: Generator = {
		"machine": machine,
		"declaration": callee.declaration,
		"task": {
			"frames": [],
			"values": [],
			"resolve": function(value) {
				ended(state);
				reached(state, result(value, true));
			},
			"reject": function(thrown) {
				ended(state);
				reached(state, { "thrown": thrown });
			},
			"yielded": function(value, frame) {
				state.state = "suspended";
				state.at = frame;
				reached(state, result(value, false));
			}
		},
		"async": async,
		"state": "suspended",
		"at": undefined,
		"outcome": undefined,
		"queue": []
	};
	const { frames, "values": stack } = machine;

	machine.frames = state.task.frames;
	machine.values = state.task.values;

	try {
		machine.bindParameters(callee, values, receiver);
	} finally {
		machine.frames = frames;
		machine.values = stack;
	}

	GENERATORS.set(object, state);
	machine.generators.add(state);

	return object;
}

// (one that's done has nothing more for a fork to keep)
function ended(state: Generator): void {
	state.state = "done";
	state.machine.generators.delete(state);
}

// Where a run of its body stops, at a yield or its end: a `next` gives what it reached, or an async one's first request
// is settled with it, and the next request runs.
function reached(state: Generator, outcome: Settled): void {
	state.outcome = outcome;

	if (state.async) {
		settle(state.queue.shift().capability, outcome);
		drain(state);
	}
}

function settle(capability: Capability, settled: Settled): void {
	if ("thrown" in settled) {
		capability.reject(settled.thrown);
	} else {
		capability.resolve(settled.value);
	}
}

// Where a generator that's done, or not yet started, is resumed with a return or a throw: it ends there, its body not run.
function finished(resumption: Resumption): Settled {
	if ("thrown" in resumption) {
		return resumption;
	}

	return result("returned" in resumption
		? resumption.returned
		: undefined, true);
}

// What a `next` gives, an iterator result, as what it settled to.
function result(value: unknown, done: boolean): Settled {
	return {
		"value": {
			"value": value,
			"done": done
		}
	};
}

function stateOf(object: object): Generator {
	const state = GENERATORS.get(object);

	if (state === undefined) {
		throw new TypeError("A generator's method was called on something other than a generator.");
	}

	return state;
}

// (whether a resumption runs the body: one that's done, or a return or throw before it starts, doesn't)
function runs(state: Generator, resumption: Resumption): boolean {
	return state.state !== "done" && (state.at !== undefined || "value" in resumption);
}

function resume(state: Generator, resumption: Resumption): void {
	state.state = "running";

	if (state.at !== undefined) {
		state.at.value = resumption;
	}

	state.machine.work(function() {
		state.machine.resume(state.task);
	});
}

function run(object: object, resumption: Resumption): unknown {
	const state = stateOf(object);

	if (state.state === "running") {
		throw new TypeError("Generator is already running");
	}

	if (runs(state, resumption)) {
		resume(state, resumption);
	} else {
		ended(state);
		state.outcome = finished(resumption);
	}

	const { outcome } = state;

	if ("thrown" in outcome) {
		throw outcome.thrown;
	}

	return outcome.value;
}

function request(object: object, resumption: Resumption): Promise<unknown> {
	const state = stateOf(object);
	const asked = capability(state.machine);

	state.queue.push({ "resumption": resumption, "capability": asked });
	drain(state);

	return asked.promise;
}

// An async generator's requests, in order, until one runs its body: what that run ends with settles it, and drains the
// rest.
function drain(state: Generator): void {
	while (state.queue.length > 0 && state.state !== "running") {
		const [{ resumption }] = state.queue;

		if (runs(state, resumption)) {
			resume(state, resumption);
		} else {
			ended(state);
			settle(state.queue.shift().capability, finished(resumption));
		}
	}
}
