import type { Scope } from "./bindings";
import type { Calling, Frame, Machine } from "./machine";
import ts from "typescript";

const { isCallExpression, isNewExpression, isStatement, isVariableDeclarationList } = ts;

// The values something came from, by the ids they were told with.
type From = ReadonlySet<number>;

const NOTHING: From = new Set();

// (how many things put in an object are each listed by what uses it whole, before it's told as one)
const FEW = 8;

// (what was written into an object other than by a name of it, as push does)
const CONTENTS = Symbol("contents");

const folds = new Set<unknown>([
	// eslint-disable-next-line ts/unbound-method -- compared, never called
	Array.prototype.reduce,
	// eslint-disable-next-line ts/unbound-method -- compared, never called
	Array.prototype.reduceRight
]);

// A host's function the program is calling, while it does: what it was given, which what it calls back is given too, and
// what that last returned.
interface Native { "from": From; "folds": boolean; "values": unknown[]; "last"?: From }

function isObject(value: unknown): value is object {
	return (typeof value === "object" && value !== null) || typeof value === "function";
}

// Which values each value the run tells was made from (F-226). A value is told once it's made, so what it came from is
// what was read as it was: each frame gathers what's read in it, and gives it to the one under it as it's left. A name and
// an object's property keep what was last put there, so reading one gathers that.
export class Origins {
	private readonly machine: Machine;
	private told = 0;
	private readonly names = new WeakMap<Scope, Map<string, From>>();
	private readonly held = new WeakMap<object, Map<unknown, From>>();
	// (what an object holds, whatever it's under: the last value it was told as, and what's been put in it since, so one that
	// grows isn't listed whole each time it's used)
	private readonly wholes = new WeakMap<object, Set<number>>();
	// (a call's is a piece for each thing it evaluates, so a parameter comes from its own argument)
	private readonly gathered = new WeakMap<Frame, Set<number>[]>();
	// (what's read with no frame left, as what a task ends with, by the task's stack)
	private readonly loose = new WeakMap<Frame[], Set<number>>();
	private readonly natives = new WeakMap<Frame, Native>();
	private readonly taking = new WeakMap<Frame, From>();
	private readonly awaited = new WeakMap<Frame, unknown>();
	private readonly waits = new WeakMap<object, unknown[]>();
	private readonly promises = new WeakMap<Frame[], object>();
	// (the branch that decided what a frame, or a call, runs)
	private readonly deciding = new WeakMap<Calling | Frame, number>();
	private passed: From[] | undefined;

	public constructor(machine: Machine) {
		this.machine = machine;
	}

	private pieces(frame: Frame | undefined): Set<number>[] {
		if (frame === undefined) {
			let loose = this.loose.get(this.machine.frames);

			if (loose === undefined) {
				loose = new Set();
				this.loose.set(this.machine.frames, loose);
			}

			return [loose];
		}

		let pieces = this.gathered.get(frame);

		if (pieces === undefined) {
			pieces = [new Set()];
			this.gathered.set(frame, pieces);
		}

		return pieces;
	}

	private add(from: From): void {
		const frame = this.machine.frames.at(-1);
		const piece = this.pieces(frame).at(-1);
		const native = frame === undefined
			? undefined
			: this.natives.get(frame);

		for (const id of from) {
			piece.add(id);
		}

		if (native !== undefined) {
			native.last = from;
		}
	}

	// What an object holds, whatever it's under.
	private whole(value: unknown): From {
		if (!isObject(value)) {
			return NOTHING;
		}

		const held = this.wholes.get(value);
		const waits = this.waits.get(value);

		return held === undefined && waits === undefined
			? NOTHING
			: new Set([
					held ?? NOTHING,
					...waits?.map((each) => this.whole(each)) ?? []
				].flatMap((from) => [...from]));
	}

	private hold(object: unknown, key: unknown, from: From): void {
		if (!isObject(object)) {
			return;
		}

		let held = this.held.get(object);

		if (held === undefined) {
			held = new Map();
			this.held.set(object, held);
		}

		held.set(key, from);

		const whole = this.wholes.get(object) ?? new Set();

		for (const id of from) {
			whole.add(id);
		}

		this.wholes.set(object, whole);
	}

	// What a frame has gathered: the one being run, by default.
	public from(frame = this.machine.frames.at(-1)): From {
		return new Set(this.pieces(frame).flatMap((piece) => [...piece]));
	}

	// A frame evaluates something: a statement starts again with each, as a loop does with each test of its condition.
	public evaluating(): void {
		const frame = this.machine.frames.at(-1);

		if (isCallExpression(frame.node) || isNewExpression(frame.node)) {
			this.pieces(frame).push(new Set());
		} else if (isStatement(frame.node) || isVariableDeclarationList(frame.node)) {
			this.gathered.set(frame, [new Set()]);
		}
	}

	public left(frame: Frame): void {
		this.add(this.from(frame));
	}

	public returned(from: From): void {
		this.add(from);
	}

	public named(scope: Scope, name: string, from = this.from()): void {
		let names = this.names.get(scope);

		if (names === undefined) {
			names = new Map();
			this.names.set(scope, names);
		}

		names.set(name, from);
	}

	public name(scope: Scope, name: string): void {
		const from = this.names.get(scope)?.get(name);

		if (from !== undefined) {
			this.add(from);
		}
	}

	public copied(scope: Scope, to: Scope): void {
		this.names.set(to, new Map(this.names.get(scope)));
	}

	// A property read comes from what was put there, and not from its object too, where that's known: how the object was
	// come by says where the value was, not what made it.
	public member(object: unknown, key: unknown): void {
		const held = isObject(object)
			? this.held.get(object)
			: undefined;

		if (held?.has(key) === true) {
			this.apart();
		}

		this.add(held?.get(key) ?? NOTHING);
		this.add(held?.get(CONTENTS) ?? NOTHING);
	}

	// What's in hand has no part in what's next, as where it's written has none in what's written.
	public apart(): void {
		this.pieces(this.machine.frames.at(-1)).at(-1).clear();
	}

	public contents(value: unknown): void {
		const whole = this.whole(value);

		if (whole.size <= FEW || this.machine.put(this.machine.frames.at(-1).node, value) === undefined) {
			this.add(whole);
		}
	}

	public put(node: ts.Node, object: unknown, key: unknown, value: unknown): void {
		this.hold(object, key, this.machine.put(node, value) ?? this.from());
	}

	// A field given its first value, which isn't told.
	public holding(object: unknown, key: unknown): void {
		this.hold(object, key, this.from());
	}

	public parameterProperty(object: unknown, scope: Scope, name: string): void {
		this.hold(object, name, this.names.get(scope)?.get(name) ?? NOTHING);
	}

	// What's thrown comes from what was read where it was, first.
	public threw(error: unknown): void {
		if (isObject(error) && !this.held.has(error)) {
			this.hold(error, CONTENTS, this.from());
		}
	}

	// A pattern's or a parameter's frame starts with what it was given.
	public given(frame: Frame, from: From): void {
		this.taking.set(frame, from);
		this.gathered.set(frame, [new Set(from)]);
	}

	// What a pattern takes from what it was given: each of its names comes from its own.
	public taken(object: unknown, key: unknown): void {
		const frame = this.machine.frames.at(-1);

		this.gathered.set(frame, [new Set(this.taking.get(frame))]);
		this.member(object, key);
	}

	// A call of the program's is about to begin: each argument's own, where each is one of `count`.
	public passing(count: number): void {
		const pieces = this.pieces(this.machine.frames.at(-1));

		this.passed = count === 0
			? []
			: pieces.slice(-count);
	}

	// What a call that's beginning was given: argument `index`, or all from there on.
	public arguments(): (index: number, rest: boolean) => From {
		const { passed } = this;
		const frame = this.machine.frames.at(-1);
		const native = frame === undefined
			? undefined
			: this.natives.get(frame);

		this.passed = undefined;

		if (passed !== undefined) {
			return (index, rest) => (rest
				? new Set(passed.slice(index).flatMap((piece) => [...piece]))
				: passed[index] ?? NOTHING);
		}

		if (native !== undefined) {
			return (index) => (index === 0 && native.folds && native.last !== undefined
				? native.last
				: native.from);
		}

		const from = frame === undefined
			? NOTHING
			: this.from(frame);

		return () => from;
	}

	// A host's function is about to be called, by the frame that's run.
	public native(fn: unknown, receiver: unknown, values: unknown[], writes: { "object": unknown; "value": unknown } | undefined): void {
		const frame = this.machine.frames.at(-1);

		if (frame === undefined) {
			return;
		}

		for (const each of [
			receiver,
			...values
		]) {
			this.contents(each);
		}

		if (writes !== undefined) {
			this.put(frame.node, writes.object, CONTENTS, writes.value);
		}

		this.natives.set(frame, { "from": this.from(frame), "folds": folds.has(fn), "values": values });
	}

	// What a host's function gave: a promise, as Promise.all's, holds what the promises it was given come to.
	public gave(value: unknown): void {
		const frame = this.machine.frames.at(-1);

		if (value instanceof Promise && frame !== undefined) {
			this.waits.set(value, this.natives.get(frame)?.values.flat() ?? []);
		}
	}

	public awaits(frame: Frame, value: unknown): void {
		this.awaited.set(frame, value);
	}

	public resumed(frame: Frame): void {
		this.contents(this.awaited.get(frame));
	}

	// An async call that goes on as a task of its own, which its promise is what's returned by.
	public split(frames: Frame[], promise: object): void {
		this.promises.set(frames, promise);
	}

	public settled(frames: Frame[]): void {
		this.hold(this.promises.get(frames), CONTENTS, this.loose.get(frames) ?? NOTHING);
	}

	public decided(id: number): void {
		this.deciding.set(this.machine.frames.at(-1), id);
	}

	// (an if's own frame is left as its branch starts)
	public decides(frame: Frame, branch: ts.Statement): void {
		const running = this.machine.frames.at(-1);

		if (running?.node === branch && this.deciding.has(frame)) {
			this.deciding.set(running, this.deciding.get(frame));
		}
	}

	public called(call: Calling): void {
		const under = this.under();

		if (under !== undefined) {
			this.deciding.set(call, under);
		}
	}

	// The nearest branch what's being run is in, in its call or the one that called it.
	public under(call?: Calling): number | undefined {
		if (call !== undefined) {
			return this.deciding.get(call);
		}

		const { frames } = this.machine;

		for (let index = frames.length - 1; index >= 0; index -= 1) {
			const frame = frames[index];
			const id = this.deciding.get(frame);

			if (id !== undefined || frame.call !== undefined) {
				return id ?? this.deciding.get(frame.call);
			}
		}

		return undefined;
	}

	// A value being told: its id, what it came from, and from here on it's what's in hand.
	public tell(value: unknown, call?: Calling, given?: From): { "id": number; "from": number[]; "under"?: number } {
		this.told += 1;

		const id = this.told;
		const under = this.under(call);
		const from = new Set([
			...given ?? this.from(),
			...this.whole(value)
		]);

		if (isObject(value) && this.wholes.has(value)) {
			this.wholes.set(value, new Set([id]));
		}

		if (given === undefined) {
			const pieces = this.pieces(this.machine.frames.at(-1));

			pieces[pieces.length - 1] = new Set([id]);
		}

		return {
			"id": id,
			"from": [...from],
			...under === undefined
				? {}
				: { "under": under }
		};
	}
}
