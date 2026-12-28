import type { Closure, Receiver } from "./bindings";
import type { Origins } from "./origins";
import type { Capability } from "./promises";
import type { Wait } from "./timers";
import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import ts from "typescript";
import { ambient, birth, closure, Halt, hoist, hoistVars, Imported, isVar, marks, NotYet, notYet, property, readsArguments, Rewind, Scope, thisParameter, UNINITIALIZED } from "./bindings";
import { CLASSES_HANDLERS } from "./classes";
import { random } from "./clock";
import { ASKED, expressionOf } from "./evaluate";
import { EXPRESSIONS } from "./expressions";
import { Fork } from "./fork";
import { bindImports, Module, REQUIRED, resolve } from "./module";
import { operand, OPERATORS, simple } from "./operators";
import { capability, perform, promiseResolve, resettle } from "./promises";
import { BUILT_IN_GLOBALS } from "./purity";
import { catches, caught, isBody, STATEMENTS, walking } from "./statements";
import { later, soon } from "./timers";

// (read off TypeScript once: its exports are in dictionary mode, so each read is a lookup)
const { isArrowFunction, isBinaryExpression, isBlock, isCallExpression, isElementAccessExpression, isExportAssignment, isExportDeclaration, isFunctionDeclaration, isFunctionLike, isIdentifier, isIfStatement, isImportDeclaration, isIterationStatement, isParameter, isPropertyAccessExpression, isReturnStatement, isSourceFile, isVariableDeclaration } = ts;
const { "ReturnStatement": RETURN_STATEMENT } = ts.SyntaxKind;

// What a package or a built-in exports, by its specifier and the file importing it: the host's, as tsval runs only the
// program's own files.
export type Load = (specifier: string, from: string) => unknown;

// What a package the host loaded is still waiting on, as one that awaits at its top level is, if it is: what imports it
// waits for it too.
export type Settling = (specifier: string, from: string) => Promise<unknown> | undefined;

// The program file a bare import names when it's one of the program's own, as a package of its repository is, and
// undefined for a package the host loads: the host's, as it's the host that finds packages (D-7).
export type Resolve = (specifier: string, from: string) => string | undefined;

// Where a specifier resolves from a file, as require.resolve answers: the host's to say, as loading is.
export type Locate = (specifier: string, from: string) => string;

// A statement keeps what it holds while its body runs, like a loop's iterator, on its frame, so a return that leaves it
// drops it with the frame.
// A pattern or parameter frame holds what it binds, as `value`.
// A block, or a module, keeps what `using` declared in it until it's left.
// A call's body frame says which function's call it is, which call of the run (from 1), when it began, and how it's been
// impure so far (D-12).
// A loop's frame counts the turns its body has begun, from 0.
// (an async call's frame, under its function's until that first awaits: its promise, and how deep the values were)
export interface Frame { "node": ts.Node; "phase": number; "scope": Scope; "iterator"?: Iterator<unknown>; "value"?: unknown; "disposables"?: Disposable[]; "call"?: Calling; "turn"?: number; "async"?: { "capability": Capability; "depth": number }; "generator"?: { "task": Task; "depth": number }; "as"?: Handler }

export interface Calling { "function": ts.Node; "id": number; "born": number; "impure": Set<Impure>; "entered": boolean }

// A value as the program makes it, said as it's made (D-14): its site's offsets and line (from 0) in its file, a name
// for it (the variable's, `return`, or a branch's `if`, `?` or operator), what it was (a branch's arm: 0 the first),
// the call it was made in (none at a top level), and the turn of each loop around it in that call, outermost first. In a
// run that keeps where each came from (F-226), what's put in an object is told too, and each has an id, the ids of those
// it came from, and the branch it was made under.
export interface Told { "file": string; "start": number; "end": number; "line": number; "name": string; "kind": "bind" | "return" | "branch" | "put"; "value": unknown; "call"?: ToldCall; "turns": number[]; "id"?: number; "from"?: number[]; "under"?: number }

// A call of the program's: which of the run (from 1), its function's name ("" for one that has none), and where the
// function is.
export interface ToldCall { "id": number; "name": string; "file": string; "line": number; "start": number; "end": number }

export type Tell = (told: Told) => void;

// What a value site is called where it's said: what it binds, or what it reads past.
function siteName(node: ts.Node): string {
	if (isParameter(node) || isVariableDeclaration(node)) {
		return node.name.getText();
	}

	if (isBinaryExpression(node)) {
		return node.left.getText();
	}

	if (isReturnStatement(node)) {
		return "return";
	}

	return isPropertyAccessExpression(node) || isElementAccessExpression(node) || isCallExpression(node)
		? node.expression.getText()
		: node.getText();
}

// What a branch is called where it's said.
function branchName(node: ts.Node): string {
	if (isIfStatement(node)) {
		return "if";
	}

	return isBinaryExpression(node)
		? node.operatorToken.getText()
		: "?";
}

export type Handler = (machine: Machine, frame: Frame) => void;

// A host function the machine answers itself when the program calls it, as it reads the machine: a promise's methods,
// the clock's and the random generator's.
export type Intrinsic = (machine: Machine, receiver: unknown, values: unknown[]) => unknown;

// When the run starts, on its clock (ms since the epoch: the host's now by default), and its random generator's seed
// (the host's random by default). A host that wants a run again gives both.
export interface Time { "now"?: number; "seed"?: number }

// A host's hook, called as each statement starts, before it runs, with its file, its line (from 0) and where the program
// is: a debugger stops the program there by not returning until it's continued, shows what it sees and the calls that
// led there, and steps by them. It steps back by returning a fork it took at an earlier stop: the program is put back
// as it was there, and the hook is called again, as that statement starts.
export type Statement = (file: string, line: number, here: Here) => Fork | undefined;

// A host's hook, called as something's thrown, before anything of the program takes it: `caught` if a `catch` the
// program is in will. One an async function's caller catches after an await isn't seen from where it's thrown.
export type Throwing = (thrown: { "error": unknown; "caught": boolean }, here: Here) => void;

// The body of a function that's one expression, as `(price) => price * 2` is: nothing in it is a statement.
function isConcise(node: ts.Node): boolean {
	return isArrowFunction(node.parent) && node.parent.body === node && !isBlock(node);
}

// The calls the program is in, what it can see in each (where it is, by default, or a caller, by its index in them), and
// a fork of it as it is, to come back to (D-8). An expression evaluated there is run as code in that call would be, what
// it calls and sets too, but stops nowhere and isn't counted in what the program ran.
export interface Here { "visible": (call?: number) => Visible; "calls": () => Call[]; "fork": () => Fork; "waits": () => Waiting[]; "evaluate": (text: string, call?: number) => unknown }

// A timer the run set that's still to fire: how it was set, its delay, how long until it's due on the run's clock, and
// what it calls.
export interface Waiting { "kind": "setTimeout" | "setInterval"; "delay": number; "in": number; "callback": (...values: unknown[]) => unknown }

// Where each of the program's calls is, innermost first, the last a module's top level: the function's name ("" for one
// that has none, none at all at a top level), and the file and line (from 0) of the statement it's running.
export interface Call { "name"?: string; "file": string; "line": number }

// The names the program can see where it is, with their values, by scope: innermost first, the last its module's. One
// that can't be read yet (an import in a cycle that hasn't run) isn't there.
export type Visible = [string, unknown][][];

// What went through a value site in a run (D-11), by its offsets in the file's text: how many values, how many of them
// nullish, how many of each tag, and up to 5 that are a boolean, a number or a string.
export interface Value { "start": number; "end": number; "seen": number; "nullish": number; "tags": Record<string, number>; "samples": (boolean | number | string)[] }

// How many times a branch took each arm in a run (D-11): an if's or a conditional's first and other, or where a logical
// operator's left decided and where its right ran.
export interface Branch { "start": number; "end": number; "arms": [number, number] }

// What made a call impure (D-12): a write to what was there before it began, something done to the world, a read of the
// clock or random numbers, or a call into code tsval can't see into.
export type Impure = "write" | "effect" | "nondeterministic" | "unwatched";

// How a function's calls went in a run (D-12), by its offsets: how many, how many were impure each way, the first
// impurity seen, and the first code it called that tsval couldn't see into.
export interface Purity { "start": number; "end": number; "calls": number; "write": number; "effect": number; "nondeterministic": number; "unwatched": number; "first"?: { "kind": Exclude<Impure, "unwatched">; "what": string }; "unseen"?: string }

export interface Observed { "values": Value[]; "branches": Branch[]; "purity": Purity[] }

// What the language itself gives every program (ECMAScript's global object): a host's own, like `fetch` or `document`,
// is only what the run is given.
const BUILT_INS = [
	...BUILT_IN_GLOBALS,
	"Infinity",
	"NaN",
	"undefined"
];

// What the editor's coverage counts (almostnode's instrument.ts): a statement that runs, not a declaration made before them.
// (and `export default` of an expression that isn't only a name)
// A value's tag: its type for a primitive, null, function, array, or an object's constructor's name (object for a plain
// one, or one with none).
function tagOf(value: unknown): string {
	if (value === null) {
		return "null";
	}

	if (typeof value !== "object") {
		return typeof value;
	}

	if (Array.isArray(value)) {
		return "array";
	}

	const name = (Object.getPrototypeOf(value) as { "constructor"?: { "name"?: unknown } } | null)?.constructor?.name;

	return typeof name === "string" && name !== "" && name !== "Object"
		? name
		: "object";
}

// (the language's own arguments object, as strict code has it, holding what a call was given)
function argumentsFrom(..._values: unknown[]): IArguments {
	// eslint-disable-next-line prefer-rest-params -- it's the object itself that's wanted
	return arguments;
}

// How many frames a program's calls may take, as nothing else ends one that calls itself for ever: far deeper than Node's
// go, and reached in half a second and 400 MB.
const DEEPEST = 1_000_000;

const SAMPLES = 5;
const SAMPLE_LENGTH = 100;

function counted(node: ts.Statement) {
	return (node.kind >= ts.SyntaxKind.FirstStatement && node.kind <= ts.SyntaxKind.LastStatement && !ambient(node)) || (isExportAssignment(node) && !isIdentifier(node.expression));
}

// A file that ran: its text, and each of its statements, where it is ([line, character], from 0) and how many times it
// started.
export interface Covered { "source": string; "statements": { "start": [number, number]; "end": [number, number]; "count": number }[] }

// (by kind, in an array: a step reads it each time)
const HANDLERS: Handler[] = [];

for (const [kind, handler] of [
	...STATEMENTS,
	...EXPRESSIONS,
	...OPERATORS,
	...CLASSES_HANDLERS
]) {
	HANDLERS[kind] = handler;
}

// Where a node is, worked out once, as it's asked for each time a statement starts or a value goes through its site:
// its file, offsets and line, what it's called where it's said, and for a statement whether it's ambient and whether
// coverage counts it.
interface Place { "file": string; "start": number; "end": number; "line": number; "character": number; "site"?: string; "branch"?: string; "function"?: string; "ambient"?: boolean; "counted"?: boolean }

export type Starting = (place: Readonly<Pick<Place, "file" | "line" | "character">>) => void;

// A statement the program goes without, as if it weren't written, by where it starts.
export type Without = Readonly<Pick<Place, "file" | "line" | "character">>;

const PLACES = new WeakMap<ts.Node, Place>();

function placeOf(node: ts.Node): Place {
	let place = PLACES.get(node);

	if (place === undefined) {
		const sourceFile = node.getSourceFile();
		const start = node.getStart(sourceFile);

		place = {
			"file": sourceFile.fileName,
			"start": start,
			"end": node.getEnd(),
			...sourceFile.getLineAndCharacterOfPosition(start)
		};
		PLACES.set(node, place);
	}

	return place;
}

function statementOf(node: ts.Statement): Place {
	const place = placeOf(node);

	if (place.counted === undefined) {
		place.ambient = ambient(node);
		place.counted = counted(node);
	}

	return place;
}

// (what a node is called as a value site, as a branch (`??` is both), or as the function a call is of)
function named(node: ts.Node, place: Place, as: "site" | "branch" | "function"): string {
	if (place[as] === undefined && as === "function") {
		place[as] = (node as ts.FunctionLikeDeclaration).name?.getText() ?? "";
	} else if (place[as] === undefined) {
		place[as] = as === "site"
			? siteName(node)
			: branchName(node);
	}

	return place[as];
}

// (each with every field a frame has, so every frame has one shape: a step reads them of each)
function frameOf(node: ts.Node, scope: Scope, value?: unknown): Frame {
	return {
		"node": node,
		"phase": 0,
		"scope": scope,
		"iterator": undefined,
		"value": value,
		"disposables": undefined,
		"call": undefined,
		"turn": undefined,
		"async": undefined,
		"as": undefined
	};
}

// What runs on its own stacks until it ends or awaits: the program, a call of an async function, or a generator, which
// stops at a yield too. What it ends with, or throws, settles its promise, or is what its generator gives.
export interface Task { "frames": Frame[]; "values": unknown[]; "resolve": (value: unknown) => void; "reject": (reason: unknown) => void; "yielded"?: (value: unknown, frame: Frame) => void }

// A timer the program set: what it calls and with what, when it's next due on the run's clock, how long it waits, whether
// it fires again, how the host waits for it, and what cancels that wait. Kept as data, so a fork keeps it.
interface Timer { "callback": (...values: unknown[]) => unknown; "values": unknown[]; "due": number; "delay": number; "every": boolean; "wait": Wait; "cancel": () => void; "holds": boolean; "context"?: unknown }

// What the host keeps for what the program does later, as Node keeps an AsyncLocalStorage's stores: captured where a
// promise is reacted to or a timer is set, and what runs then runs within it.
export interface Context { "capture": () => unknown; "within": <T>(captured: unknown, run: () => T) => T }

// What an await settled to, kept on its frame for when the task resumes.
export type Settled = { "value": unknown } | { "thrown": unknown };

export class Machine {
	// (the stacks of the task running now)
	public frames: Frame[] = [];
	public values: unknown[] = [];
	// (an await's frame and what it awaits, set by the await and taken by the task, which stops there)
	public awaiting: { "frame": Frame; "value": unknown } | undefined;
	public context: Context | undefined;
	// (a yield's frame and what it yields, taken the same way)
	public yielding: { "frame": Frame; "value": unknown } | undefined;
	// (rejected with the Halt that ends the program, if one does)
	public readonly halting = Promise.withResolvers<never>();
	public readonly globals: Record<string, unknown>;
	public readonly modules = new Map<string, Module>();
	// (the file the run is of, which require.main is)
	public main: Module | undefined;
	// (where a file's imports are found from, if it isn't where the file is: code given to node -e is in a file of its own)
	public place: ((file: string) => string) | undefined;
	// (by file, each statement that started, and how many times)
	public readonly ran = new Map<string, Map<ts.Statement, number>>();
	// (each site by its node, which says its file and offsets once the run is said)
	public readonly sites = new Map<ts.Node, Omit<Value, "start" | "end">>();
	// (what the host is told of each value as it's made, D-14)
	public told?: Tell;
	// (which values each came from, where the run's asked to keep it)
	public origins?: Origins;
	// (told each statement coverage counts as it starts, by its place, one object for each statement)
	public begun?: Starting;
	// (the statement it goes without, if it does)
	public without?: readonly Without[];
	// (Node's nextTick queue, run as a timer's callback returns, RunOptions' ticks)
	public ticks?: () => void;

	public locate?: Locate;
	public settling?: Settling;
	public readonly arms = new Map<ts.Node, [number, number]>();
	public readonly purity = new Map<ts.Node, Omit<Purity, "start" | "end">>();
	// (the host's functions that are effects, by what to call them, as its console's)
	public readonly effects: Map<unknown, string>;
	// (each promise of the program's not yet settled, each of the host's it reacts to, and each generator not done, which
	// a fork keeps)
	public readonly unsettled = new Set<object>();
	public readonly adopted = new Map<Promise<unknown>, object>();
	public readonly generators = new Set<{ "task": Task }>();

	public readonly load: Load;
	public readonly resolve: Resolve | undefined;
	public readonly starting: Statement | undefined;
	// (the same, as a function's one expression starts, which coverage doesn't count)
	public readonly entering: Statement | undefined;
	// (a timer moves it as it fires, to when it was due, and a promise of the host's the program waits on, as it settles,
	// to the host's time: D-26)
	public clock: number;
	// (when the run began, on its clock and on the host's)
	private readonly origin: number;
	private readonly began = Date.now();
	// (the timers set and not yet fired, by the id the program was given, and what waits for the last of them)
	private readonly timers = new Map<number, Timer>();
	private timed = 0;
	// (whether the run's waits are skipped, and what cancels the host's turn the next due timer fires on then)
	private skipping = false;
	private ticking: (() => void) | undefined;
	private quieted: PromiseWithResolvers<void> | undefined;
	private untimely: { "error": unknown } | undefined;
	private halted: Halt | undefined;
	// (promise jobs, in the order they were queued, and whether a task or a job is running: one queued then waits for it)
	private readonly jobs: { "run": (...values: unknown[]) => void; "values": unknown[] }[] = [];
	private working = false;
	private seed: number;
	// (the frames a throw can unwind to start here: above a native call's, as one of the program's functions it calls
	// runs on the same stack, and what it throws goes back through the native code)
	private floor = 0;
	// (how many calls the run has made)
	private called = 0;
	private readonly births = marks<number>();
	// (what the host gave the run, which a fork doesn't keep; the task running, and how many, one inside another as a
	// generator runs in its caller's; the program functions native code is running; the tasks waiting on an await; and how
	// many times it has stepped back, so what the host calls back from before it doesn't run on)
	private readonly host = new WeakSet<object>();
	private task: Task | undefined;
	private depth = 0;
	private nesting = 0;
	private readonly waiting = new Set<Task>();
	private epoch = 0;
	// (a statement just started, for the host's hook)
	private starts: Frame | undefined;
	// (told of each throw; and the one going out through native code, told already)
	public throwing?: Throwing;
	private thrown: { "error": unknown } | undefined;
	// (whether it's running an expression its host asked of it)
	private asked = false;
	private readonly here: Here = {
		"visible": (call = 0) => this.visible(this.running()[call].frame.scope),
		"calls": () => this.calls(),
		"fork": () => this.fork(),
		"waits": () => Array.from(this.timers.values(), (timer) => ({
			"kind": timer.every
				? "setInterval"
				: "setTimeout",
			"delay": timer.delay,
			"in": Math.max(0, timer.due - this.clock),
			"callback": timer.callback
		})),
		"evaluate": (text, call = 0) => this.ask(text, call)
	};

	public constructor(globals: Record<string, unknown>, load?: Load, time: Time = {}, starting?: Statement, resolve?: Resolve, effects = new Map<unknown, string>(), entering?: Statement) {
		this.load = load;
		this.effects = effects;
		this.resolve = resolve;
		this.starting = starting;
		this.entering = entering;
		this.globals = globals;
		this.clock = time.now ?? this.began;
		this.origin = this.clock;
		this.seed = (time.seed ?? Math.floor(Math.random() * 2 ** 32)) >>> 0;
		this.hold(this);

		// The run's globals are the program's global object, so the built-ins go on it, out of its keys as the language's
		// are, and `globalThis` is it.
		for (const value of Object.values(globals)) {
			this.hold(value);
		}

		// (one the host lacks, as a browser does SharedArrayBuffer unless it's cross-origin isolated, the program lacks too)
		for (const name of [...BUILT_INS, "globalThis"].filter((each) => each in globalThis)) {
			this.hold((globalThis as Record<string, unknown>)[name]);

			if (!Object.hasOwn(globals, name)) {
				Object.defineProperty(globals, name, {
					"configurable": true,
					"writable": true,
					"value": name === "globalThis"
						? globals
						: (globalThis as Record<string, unknown>)[name]
				});
			}
		}
	}

	public enter(node: ts.Node, scope = this.frames.at(-1).scope, value?: unknown): void {
		this.frames.push(frameOf(node, scope, value));
	}

	// (a node run as something other than what its kind says, as a literal is a pattern on an assignment's left)
	public enterAs(as: Handler, node: ts.Node, scope: Scope, value?: unknown): void {
		const frame = frameOf(node, scope, value);

		frame.as = as;
		this.frames.push(frame);
	}

	// An expression's value onto the stack: a simple one's at once (operand), with no frame of its own, and any other's
	// from its frame, as it's left.
	public evaluate(node: ts.Expression, scope = this.frames.at(-1).scope): void {
		this.origins?.evaluating();

		if (simple(node)) {
			this.values.push(operand(this, node, scope));
		} else {
			this.frames.push(frameOf(node, scope));
		}
	}

	public leave(value: unknown): void {
		const frame = this.frames.pop();

		this.values.push(value);
		this.origins?.left(frame);
	}

	// (the host's hook is called as the statement's frame is first stepped, so the calls it's in end with it, and what
	// started it has moved on, as a fork taken there has to have)
	public statement(node: ts.Statement, scope = this.frames.at(-1).scope): void {
		const loop = this.frames.at(-1);

		if (loop !== undefined && (loop.node as ts.IterationStatement).statement === node && isIterationStatement(loop.node, false)) {
			loop.turn = (loop.turn ?? -1) + 1;
		}

		const place = statementOf(node);

		if (place.ambient) {
			return;
		}

		if (this.without !== undefined && place.counted && this.without.some((each) => place.line === each.line && place.character === each.character && place.file === each.file)) {
			return;
		}

		const frame = frameOf(node, scope);

		this.frames.push(frame);

		if (place.counted && !this.asked) {
			this.starts = frame;
			this.begun?.(place);

			let statements = this.ran.get(place.file);

			if (statements === undefined) {
				statements = new Map();
				this.ran.set(place.file, statements);
			}

			statements.set(node, (statements.get(node) ?? 0) + 1);
		}
	}

	// A value going through a value site (D-11), said to the host (D-14). A parameter is bound before its call's frame
	// is, so it's given its call.
	public observe(node: ts.Node, value: unknown, calling?: Calling, from?: ReadonlySet<number>): ReadonlySet<number> | undefined {
		if (this.asked) {
			return undefined;
		}

		const told = this.tell(node, "site", node.kind === RETURN_STATEMENT
			? "return"
			: "bind", value, calling, from);

		let site = this.sites.get(node);

		if (site === undefined) {
			site = {
				"seen": 0,
				"nullish": 0,
				"tags": {},
				"samples": []
			};
			this.sites.set(node, site);
		}

		const tag = tagOf(value);

		site.seen += 1;

		if (value === undefined || value === null) {
			site.nullish += 1;
		}

		site.tags[tag] = (site.tags[tag] ?? 0) + 1;

		if ((typeof value === "boolean" || typeof value === "number" || typeof value === "string") && site.samples.length < SAMPLES) {
			const sample = typeof value === "string"
				? value.slice(0, SAMPLE_LENGTH)
				: value;

			if (!site.samples.includes(sample)) {
				site.samples.push(sample);
			}
		}

		return told;
	}

	// A value put in an object, told where the run keeps what each came from.
	public put(node: ts.Node, value: unknown): ReadonlySet<number> | undefined {
		return this.asked
			? undefined
			: this.tell(node, "site", "put", value);
	}

	// A branch taking an arm (D-11).
	public arm(node: ts.Node, index: 0 | 1): void {
		if (this.asked) {
			return;
		}

		let arms = this.arms.get(node);

		if (arms === undefined) {
			arms = [0, 0];
			this.arms.set(node, arms);
		}

		const [id] = this.tell(node, "branch", "branch", index) ?? [];

		if (id !== undefined) {
			this.origins.decided(id);
		}

		arms[index] += 1;
	}

	// What the program made, born now (D-12).
	public made<Value>(value: Value): Value {
		if ((typeof value === "object" && value !== null) || typeof value === "function") {
			this.births.set(value, birth());
		}

		return value;
	}

	// When a value was born: what the program didn't make, before every call.
	public bornOf(value: unknown): number {
		return this.births.get(value) ?? 0;
	}

	// Something that makes each call on the stack impure, told to each (D-12): a write only to the calls that began after
	// what it wrote was born, as one that began later made it.
	public wrote(born: number, what: string, kind: Impure = "write"): void {
		if (this.asked) {
			return;
		}

		for (let index = this.frames.length - 1; index >= 0; index -= 1) {
			const { call } = this.frames[index];

			// (calls began in order, so what one made, those under it didn't)
			if (call !== undefined && kind === "write" && born >= call.born) {
				return;
			}

			if (call !== undefined && !call.impure.has(kind)) {
				this.impure(call, kind, what);
			}
		}
	}

	// (a function an expression asked of it made, called later, is no file's)
	private files(): [string, Map<ts.Statement, number>][] {
		return [...this.ran].filter(([file]) => file !== ASKED);
	}

	// By file, the lines its statements started on.
	public lines(): Record<string, number[]> {
		return Object.fromEntries(this.files().map(([file, statements]) => [
			file,
			[
				...new Set([
					...statements.keys()
				].map((node) => placeOf(node).line))
			].toSorted((one, other) => one - other)
		]));
	}

	// Each file that ran, as it was then, with every statement it has and how many times each started, 0 included.
	public covered(): Record<string, Covered> {
		return Object.fromEntries(this.files().map(function([file, ran]) {
			const sourceFile = [
				...ran.keys()
			][0].getSourceFile();
			const statements: Covered["statements"] = [];

			function position(offset: number): [number, number] {
				const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);

				return [line, character];
			}

			ts.forEachChild(sourceFile, function visit(node) {
				if (ambient(node)) {
					return;
				}

				if (counted(node as ts.Statement)) {
					statements.push({
						"start": position(node.getStart(sourceFile)),
						"end": position(node.getEnd()),
						"count": ran.get(node as ts.Statement) ?? 0
					});
				}

				ts.forEachChild(node, visit);
			});

			return [
				file,
				{ "source": sourceFile.text, "statements": statements }
			];
		}));
	}

	// By file, what went through its sites, and how its functions' calls went.
	public observed(): Record<string, Observed> {
		const observed: Record<string, Observed> = {};
		const of = (node: ts.Node) => {
			const file = node.getSourceFile().fileName;

			observed[file] ??= { "values": [], "branches": [], "purity": [] };

			return observed[file];
		};

		for (const [node, site] of this.sites) {
			of(node).values.push({
				"start": node.getStart(),
				"end": node.getEnd(),
				...site
			});
		}

		for (const [node, arms] of this.arms) {
			of(node).branches.push({
				"start": node.getStart(),
				"end": node.getEnd(),
				"arms": arms
			});
		}

		for (const [node, purity] of this.purity) {
			of(node).purity.push({
				"start": node.getStart(),
				"end": node.getEnd(),
				...purity
			});
		}

		delete observed[ASKED];

		return observed;
	}

	public visible(scope: Scope): Visible {
		const scopes: Visible = [];

		for (let each = scope; each !== undefined; each = each.parent) {
			scopes.push([...each.bindings].flatMap(([name, value]) => {
				if (value === UNINITIALIZED) {
					return [];
				}

				try {
					return [
						[
							name,
							value instanceof Imported
								? this.read(value)
								: value
						]
					];
				} catch {
					return [];
				}
			}));
		}

		return scopes;
	}

	// (each call's body is a frame, and so is a module's, under what it's running: a call that hasn't started a statement
	// yet, as a module whose imports run first hasn't, isn't one yet)
	public calls(): Call[] {
		return this.running().map(function({ name, frame }) {
			const sourceFile = frame.node.getSourceFile();

			return {
				...name === undefined
					? {}
					: { "name": name },
				"file": sourceFile.fileName,
				"line": sourceFile.getLineAndCharacterOfPosition(frame.node.getStart()).line
			};
		});
	}

	public declares(name: string, scope: Scope): boolean {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				return true;
			}
		}

		return Object.hasOwn(this.globals, name);
	}

	public lookup(name: string, scope: Scope): unknown {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				const value = each.bindings.get(name);

				if (value === UNINITIALIZED) {
					throw new ReferenceError(`Cannot access '${name}' before initialization`);
				}

				this.origins?.name(each, name);

				return value instanceof Imported
					? this.read(value)
					: value;
			}
		}

		if (Object.hasOwn(this.globals, name)) {
			return this.globals[name];
		}

		throw new ReferenceError(name + " is not defined");
	}

	// A name assigned to: the binding the nearest scope has, or the global object's property. An import can't be.
	public assign(name: string, value: unknown, scope: Scope): void {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				if (each.bindings.get(name) === UNINITIALIZED) {
					throw new ReferenceError(`Cannot access '${name}' before initialization`);
				}

				if (each.bindings.get(name) instanceof Imported || each.constants.has(name)) {
					throw new TypeError("Assignment to constant variable.");
				}

				this.wrote(each.born, name);
				each.bindings.set(name, value);
				this.origins?.named(each, name);

				return;
			}
		}

		if (!Object.hasOwn(this.globals, name)) {
			throw new ReferenceError(name + " is not defined");
		}

		this.wrote(0, name);

		this.globals[name] = value;
	}

	public read(imported: Imported): unknown {
		// (a module's export is a binding of its own, so one it hasn't set is read before it's declared: in a cycle of
		// imports, the module importing it hasn't finished running)
		if (imported.source instanceof Scope && !imported.source.bindings.has(imported.name)) {
			throw new ReferenceError(`Cannot access '${imported.name}' before initialization`);
		}

		if (imported.source instanceof Scope) {
			return this.lookup(imported.name, imported.source);
		}

		return imported.source instanceof Module
			? this.exported(imported.source, imported.name)
			: property(imported.source, imported.name);
	}

	// What a program module exports under a name, read from where it's exported from.
	public exported(module: Module, name: string): unknown {
		const imported = module.exports(this).get(name);

		if (imported === undefined) {
			throw new SyntaxError(`The requested module '${module.sourceFile.fileName}' does not provide an export named '${name}'`);
		}

		return this.read(imported);
	}

	// What a specifier names, from a file: a program file's module, or what the host loads for a package. A CommonJS file has
	// run by then, and what it exports is imported as a package's is.
	public source(specifier: string, from: string): Module | object {
		const file = this.fileOf(specifier, from);

		if (file === undefined) {
			return this.loaded(specifier, from);
		}

		const module = this.modules.get(file) ?? this.module(file);

		return module.commonJs === undefined
			? module
			: this.exportsOf(module) as object;
	}

	// The program's file a specifier names, from another: undefined where it's a package's. (a data: URL is a module of the
	// program's own, as Node imports one)
	private fileOf(specifier: string, from: string, extensions?: string[]): string | undefined {
		if (specifier.startsWith("data:")) {
			return specifier;
		}

		const near = this.place?.(from) ?? from;

		return /^\.{1,2}(?:\/|$)/u.test(specifier)
			? resolve(specifier, near, extensions)
			: this.resolve?.(specifier, near)?.replaceAll("\\", "/");
	}

	private loaded(specifier: string, from: string): object {
		if (this.load === undefined) {
			throw new Error(`Loading the package ${specifier} takes a host's load, and this run has none.`);
		}

		const loaded = this.load(specifier, this.place?.(from) ?? from) as object;

		this.hold(loaded);

		return loaded;
	}

	// What an import of a package waits for, where it's still settling.
	public settlingOf(specifier: string, from: string): Promise<unknown> | undefined {
		return this.settling?.(specifier, this.place?.(from) ?? from);
	}

	// A CommonJS file's exports, once it has run: now, above whatever asked for it, or as far as it's got in a cycle.
	private exportsOf(module: Module): unknown {
		if (!module.linked) {
			try {
				this.nested(() => {
					this.start(module);
				});
			} catch (error) {
				// (as Node drops it from require's cache, so it's tried again if it's asked for again)
				this.modules.delete(module.sourceFile.fileName);

				throw error;
			}

			module.commonJs.loaded = true;
		}

		return module.commonJs.exports;
	}

	private requireOf(from: string): unknown {
		const parsed = new Map<string, unknown>();
		const require = (specifier: string): unknown => {
			const file = this.fileOf(specifier, from, REQUIRED);

			if (file === undefined) {
				return this.loaded(specifier, from);
			}

			if (file.endsWith(".json")) {
				if (!parsed.has(file)) {
					parsed.set(file, JSON.parse(fs.readFileSync(file)));
				}

				return parsed.get(file);
			}

			const module = this.modules.get(file) ?? this.module(file);

			if (module.commonJs !== undefined) {
				return this.exportsOf(module);
			}

			if (!module.linked) {
				this.nested(() => {
					this.start(module);
				});
			}

			return module.namespace(this);
		};

		return Object.defineProperty(Object.assign(require, {
			"resolve": (specifier: string) => this.fileOf(specifier, from, REQUIRED) ?? this.located(specifier, this.place?.(from) ?? from),
			"cache": {}
		}), "main", {
			"get": () => this.main?.commonJs
		});
	}

	public located(specifier: string, from: string): string {
		if (this.locate === undefined) {
			throw new Error(`Resolving ${specifier} takes a host's locate, and this run has none.`);
		}

		return this.locate(specifier, from);
	}

	// (TypeScript names a source file with forward slashes, so every path here is one)
	public module(file: string): Module {
		const module = new Module(file);

		// (a file's URL, or a built-in's node: one)
		module.meta["resolve"] = (specifier) => {
			const located = this.located(specifier, file);

			return path.isAbsolute(located)
				? url.pathToFileURL(located).href
				: `node:${located.replace(/^node:/u, "")}`;
		};

		this.modules.set(file, module);

		if (module.commonJs !== undefined) {
			for (const [name, value] of Object.entries({
				"require": this.requireOf(file),
				"module": module.commonJs,
				"exports": module.commonJs.exports,
				"__filename": file,
				"__dirname": path.posix.dirname(file)
			})) {
				module.scope.parent.bindings.set(name, value);
			}
		}

		return module;
	}

	public start(module: Module): void {
		this.enter(module.sourceFile, module.scope);
	}

	// The module's functions are declared and its imports and re-exports bound, then the files they're from that haven't
	// run are pushed above it, last first, so the first runs first. It gives what its packages are still waiting on, if any.
	public link(sourceFile: ts.SourceFile, scope: Scope): Promise<unknown> | undefined {
		const starting: Module[] = [];
		const waits: Promise<unknown>[] = [];
		// (a package loads here, from the host, before the program's files this one imports run)
		const load = (specifier: ts.Expression): Module | object => {
			const imported = this.source((specifier as ts.StringLiteral).text, sourceFile.fileName);

			const settling = imported instanceof Module
				? undefined
				: this.settlingOf((specifier as ts.StringLiteral).text, sourceFile.fileName);

			if (settling !== undefined) {
				waits.push(settling);
			}

			// (one queued by another importer but not started yet is started above this one too, so it runs before this one)
			if (imported instanceof Module && !imported.linked && !starting.includes(imported)) {
				starting.push(imported);
			}

			return imported;
		};

		hoist(this, sourceFile.statements, scope);
		hoistVars(sourceFile, scope);

		// (what a re-export names is read through the module's exports, so linking only loads where it's from)
		for (const statement of sourceFile.statements) {
			if (isImportDeclaration(statement) && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
				bindImports(statement, load(statement.moduleSpecifier), scope, this);
			} else if (isExportDeclaration(statement) && !statement.isTypeOnly && statement.moduleSpecifier !== undefined) {
				load(statement.moduleSpecifier);
			} else if (isFunctionDeclaration(statement) && statement.name === undefined && statement.body !== undefined) {
				// (`export default function() {}`, which only the module's exports name)
				scope.bindings.set("default", closure(this, statement, scope));
			}
		}

		for (const imported of starting.toReversed()) {
			this.start(imported);
		}

		// (one a require runs can't wait)
		return waits.length === 0 || this.nesting > 0
			? undefined
			: Promise.all(waits);
	}

	// What a declaration names: an identifier takes the value, and a pattern takes it apart on a frame of its own, above
	// the caller's, so a default in it is evaluated as any expression is.
	public declare(name: ts.BindingName, value: unknown, scope: Scope, from = this.origins?.from()): void {
		if (!isIdentifier(name)) {
			this.enter(name, scope, value);
			this.origins?.given(this.frames.at(-1), from);
		} else if (isVar(name)) {
			this.assign(name.text, value, scope);
		} else {
			scope.bindings.set(name.text, value);
			this.origins?.named(scope, name.text, from);
		}
	}

	// The body's frame goes on the stack, in a scope holding the parameters and, but for an arrow's, its `this`. A
	// parameter that's a pattern, or is left undefined and has a default, is bound first, in order, from a frame of its
	// own above the body's.
	public call(callee: Closure, values: unknown[], receiver: Receiver = { "this": undefined }): void {
		const { declaration } = callee;

		if (this.frames.length > DEEPEST) {
			throw new RangeError("Maximum call stack size exceeded");
		}

		// (born before the scope it binds its parameters in, which is its own)
		const born = birth();
		const scope = new Scope(callee.scope, isArrowFunction(declaration)
			? undefined
			: receiver);
		const purity = this.purity.get(declaration) ?? {
			"calls": 0,
			"write": 0,
			"effect": 0,
			"nondeterministic": 0,
			"unwatched": 0
		};

		if (!this.asked) {
			purity.calls += 1;
			this.purity.set(declaration, purity);
		}

		const pending: Frame[] = [];
		const calling: Calling = {
			"function": declaration,
			"id": this.called += 1,
			"born": born,
			"impure": new Set(),
			"entered": false
		};

		const given = this.origins?.arguments();

		this.origins?.called(calling);
		callee.arguments ??= !isArrowFunction(declaration) && readsArguments(declaration);

		if (callee.arguments) {
			scope.bindings.set("arguments", this.made(argumentsFrom(...values)));
		}

		const { parameters } = declaration;
		const skipped = thisParameter(declaration);

		for (let at = skipped; at < parameters.length; at += 1) {
			const parameter = parameters[at];
			const index = at - skipped;
			const value = parameter.dotDotDotToken === undefined
				? values[index]
				: values.slice(index);

			let from = given?.(index, parameter.dotDotDotToken !== undefined);

			if (isIdentifier(parameter.name)) {
				from = this.observe(parameter, value, calling, from);
			}

			if (isIdentifier(parameter.name) && (parameter.initializer === undefined || value !== undefined)) {
				scope.bindings.set(parameter.name.text, value);
				this.origins?.named(scope, parameter.name.text, from);
			} else {
				pending.push(frameOf(parameter, scope, value));
				this.origins?.given(pending.at(-1), from);
			}
		}

		this.enter(declaration.body, scope);
		this.frames.at(-1).call = calling;
		this.frames.push(...pending.toReversed());
	}

	// A program function native code called, as `[1, 2].map(double)` calls `double`, or a class it constructed: `begin`
	// puts its frames on the stack, and it runs to its end here, above the native caller's, and the one value it leaves
	// is what the native call gets. What it throws leaves its frames.
	public nested(begin: () => void): unknown {
		return this.work(() => {
			const frames = this.frames.length;
			const stack = this.values.length;
			const { floor } = this;

			this.floor = frames;
			this.nesting += 1;

			try {
				begin();

				while (this.frames.length > frames) {
					this.step();
				}

				// (a module's leaves none)
				return this.values.length > stack
					? this.values.pop()
					: undefined;
			} catch (error) {
				this.frames.length = frames;
				this.values.length = stack;

				if (error instanceof Halt) {
					this.halt(error);
				}

				throw error;
			} finally {
				this.floor = floor;
				this.nesting -= 1;
			}
		});
	}

	// A generator's call, on its own stacks: its parameters are bound now, their defaults and patterns run, as the
	// language binds them at the call, and its body is left for its first `next`. What they throw, the call throws.
	public bindParameters(callee: Closure, values: unknown[], receiver: Receiver): void {
		const { floor } = this;

		this.floor = 0;

		try {
			this.call(callee, values, receiver);

			while (this.frames.length > 1) {
				this.step();
			}
		} finally {
			this.floor = floor;
		}
	}

	public random(): number {
		const [value, seed] = random(this.seed);

		this.seed = seed;

		return value;
	}

	// Each job is a microtask of the host's, queued with it, which runs the machine's next: so the program's jobs and the
	// host's run in the order they were queued, as one queue's would, and what the host calls in to do, as a package's
	// emitter calling the program's listener, ends before what it queued runs. A job is its function and what it's called
	// with, so a fork keeps what it will run with.
	public within<T>(captured: unknown, run: () => T): T {
		return this.context === undefined
			? run()
			: this.context.within(captured, run);
	}

	public queue<T extends unknown[]>(run: (...values: T) => void, ...values: T): void {
		this.jobs.push({ "run": run as (...values: unknown[]) => void, "values": values });
		this.pump();
	}

	// What the program does runs from here, outermost: a step back is put back here, and the task it was taken in runs
	// again from where it was taken.
	public work<T>(run: () => T): T {
		if (this.working) {
			return run();
		}

		this.working = true;

		let back: Fork | undefined;

		try {
			for (;;) {
				try {
					if (back === undefined) {
						return run();
					}

					this.rewind(back);

					return undefined;
				} catch (error) {
					if (!(error instanceof Rewind)) {
						throw error;
					}

					({ "fork": back } = error);
				}
			}
		} finally {
			this.working = false;
		}
	}

	// The host's time, on the run's clock: when the run began on it, and how long the host's has run since. A promise of
	// the host's that the program waits on moves the clock to it as it settles, as the time a package reads has passed for
	// the program too (D-26).
	public hostTime(): number {
		return this.origin + Date.now() - this.began;
	}

	// A timer: its callback is called once the host's timer fires, the clock moved to when it was due. (a program's
	// function runs to its end, Machine.nested, or gives its promise) One that throws ends the run with what it threw, as an
	// uncaught exception ends Node's. One set to fire `every` delay fires again, each time due a delay later, until it's
	// cleared. An immediate waits on the host's next turn instead.
	public timer(callback: (...values: unknown[]) => unknown, delay: number, values: unknown[], every = false, wait: Wait = later): number {
		this.timed += 1;

		const timer: Timer = {
			"callback": callback,
			"values": values,
			"due": this.clock + Math.max(0, delay),
			"delay": Math.max(0, delay),
			"every": every,
			"wait": wait,
			"cancel": undefined,
			"holds": true,
			"context": this.context?.capture()
		};

		this.timers.set(this.timed, timer);
		this.schedule(this.timed, timer);

		return this.timed;
	}

	// Skip Waits (F-47): each timer fires as soon as nothing else is left to do, the next due first, the clock moved to when
	// it was due. Or, not skipped, the host waits each out again.
	public skipWaits(skips: boolean): void {
		this.skipping = skips;
		this.ticking?.();
		this.ticking = undefined;

		for (const [id, timer] of this.timers) {
			timer.cancel();
			this.schedule(id, timer);
		}
	}

	public untimer(id: number): void {
		this.timers.get(id)?.cancel();
		this.timers.delete(id);

		if (!this.holding()) {
			this.quieted?.resolve();
		}
	}

	// Whether a timer keeps the run going, as Node's Timeout ref and unref say: one that doesn't still fires while another
	// does.
	public holds(id: number, holds: boolean): void {
		const timer = this.timers.get(id);

		if (timer !== undefined) {
			timer.holds = holds;
		}

		if (!this.holding()) {
			this.quieted?.resolve();
		}
	}

	public held(id: number): boolean {
		return this.timers.get(id)?.holds ?? false;
	}

	// Once no timer that holds the run is set, or one has thrown: whether there was one to wait for.
	public async quiet(): Promise<boolean> {
		if (this.untimely !== undefined) {
			throw this.untimely.error;
		}

		if (this.holding()) {
			this.quieted = Promise.withResolvers<void>();
			await this.quieted.promise;
			await this.quiet();

			return true;
		}

		// (a job of the program's still to run may set one, as a promise's does that settles as the last timer goes)
		await new Promise<void>((resolve) => {
			soon(resolve, 0);
		});

		if (this.holding() || this.untimely !== undefined) {
			await this.quiet();

			return true;
		}

		return false;
	}

	// The run is over: the timers left, which didn't hold it, never fire.
	public ended(): void {
		for (const id of [
			...this.timers.keys()
		]) {
			this.untimer(id);
		}
	}

	// Something that runs as a task of its own: `begin` puts its first frames on the task's stacks.
	public spawn(begin: (machine: Machine) => void): Promise<unknown> {
		const { promise, resolve, reject } = capability(this);

		this.work(() => {
			this.resume({
				"frames": [],
				"values": [],
				"resolve": resolve,
				"reject": reject
			}, begin);
		});

		return promise;
	}

	// An async function's call: it runs on its caller's stacks, above a frame of its own, until it first awaits, when its
	// frames go on as a task of their own and that frame leaves the promise it gives (Machine.split). What it returns or
	// throws settles the promise.
	public callAsync(callee: Closure, values: unknown[], receiver?: Receiver): void {
		this.enter(callee.declaration, callee.scope);
		this.frames.at(-1).async = {
			"capability": capability(this),
			"depth": this.values.length
		};
		this.call(callee, values, receiver);
	}

	// A task runs on its own stacks until it ends, awaits or yields. What it awaits resumes it when that settles, as a job in the
	// machine's queue, as the language's await does.
	public resume(task: Task, begin?: (machine: Machine) => void): void {
		const { frames, values, floor, "task": running } = this;

		this.frames = task.frames;
		this.values = task.values;
		this.floor = 0;
		this.task = task;
		this.depth += 1;

		try {
			begin?.(this);

			while (this.frames.length > 0 && this.awaiting === undefined && this.yielding === undefined) {
				this.step();
			}
		} catch (error) {
			this.awaiting = undefined;
			this.yielding = undefined;

			if (error instanceof Rewind) {
				throw error;
			}

			if (!(error instanceof Halt)) {
				task.reject(error);

				return;
			}

			// (out through the task it was called from, if it was, as a throw no catch takes)
			this.halt(error);

			if (this.depth > 1) {
				throw error;
			}

			return;
		} finally {
			this.frames = frames;
			this.values = values;
			this.floor = floor;
			this.task = running;
			this.depth -= 1;
		}

		const { awaiting, yielding } = this;

		if (yielding !== undefined) {
			this.yielding = undefined;
			task.yielded(yielding.value, yielding.frame);

			return;
		}

		if (awaiting === undefined) {
			this.origins?.settled(task.frames);
			task.resolve(task.values.pop());

			return;
		}

		this.awaiting = undefined;
		this.wait(task, awaiting);
	}

	public step(): void {
		const frame = this.frames.at(-1);

		if (this.starts === frame) {
			this.starts = undefined;
			this.started(frame.node as ts.Statement);
		}

		// (as its body is first stepped, its parameters bound)
		if (frame.call?.entered === false) {
			frame.call.entered = true;

			if (this.entering !== undefined && isConcise(frame.node)) {
				this.started(frame.node);
			}
		}

		if (frame.async !== undefined) {
			this.returned(frame);

			return;
		}

		// (a generator run in place, whose body has returned what's on the stack)
		if (frame.generator !== undefined) {
			const value = this.values.pop();

			frame.generator.task.resolve(value);
			this.leave({ "value": value, "done": true });

			return;
		}

		const handler = frame.as ?? HANDLERS[frame.node.kind];

		if (handler === undefined) {
			throw notYet(frame.node);
		}

		try {
			handler(this, frame);
		} catch (error) {
			if (error instanceof NotYet || error instanceof Rewind || error instanceof Halt) {
				throw error;
			}

			if (this.throwing !== undefined && !this.asked && (this.thrown === undefined || this.thrown.error !== error)) {
				this.throwing({ "error": error, "caught": catches(this.frames) }, this.here);
			}

			this.origins?.threw(error);

			if (!caught(this, error, this.floor)) {
				this.thrown = { "error": error };

				throw error;
			}

			this.thrown = undefined;
		}

		if (this.awaiting !== undefined) {
			this.split();
		}

		if (this.yielding !== undefined) {
			this.yieldInPlace();
		}
	}

	// What an expression the host asks about is worth in a call the program's in, run above where it's stopped.
	private ask(text: string, call: number): unknown {
		const expression = expressionOf(text);
		const { scope } = this.running()[call].frame;
		const { starts, thrown, asked } = this;

		this.asked = true;

		try {
			return this.nested(() => {
				this.evaluate(expression, scope);
			});
		} finally {
			this.asked = asked;
			this.starts = starts;
			this.thrown = thrown;
		}
	}

	// The program as it is now, to step back to (D-8).
	public fork(): Fork {
		const unforkable = this.unforkable();

		if (unforkable !== undefined) {
			throw new NotYet(unforkable);
		}

		return new Fork({
			"task": this.task,
			"seed": this.seed,
			"clock": this.clock,
			"timed": this.timed
		}, [
			this.task,
			this.waiting,
			this.timers,
			this.unsettled,
			this.adopted,
			this.generators,
			this.jobs,
			this.globals,
			this.modules
		], this.host);
	}

	// The call the program is in, its innermost (none at a top level), and the turn of each loop around where it is in
	// that call, outermost first.
	private where(): { "call"?: Calling; "turns": number[] } {
		const turns: number[] = [];

		for (let index = this.frames.length - 1; index >= 0; index -= 1) {
			const { call, turn } = this.frames[index];

			if (call !== undefined) {
				return {
					"call": call,
					"turns": turns.reverse()
				};
			}

			if (turn !== undefined) {
				turns.push(turn);
			}
		}

		return {
			"turns": turns.reverse()
		};
	}

	private tell(node: ts.Node, as: "site" | "branch", kind: Told["kind"], value: unknown, fresh?: Calling, given?: ReadonlySet<number>): ReadonlySet<number> | undefined {
		if (this.told === undefined) {
			return undefined;
		}

		const origin = this.origins?.tell(value, fresh, given);

		const place = placeOf(node);
		const { file, start, end, line } = place;
		const name = named(node, place, as);
		const { call, turns } = fresh === undefined
			? this.where()
			: {
					"call": fresh,
					"turns": []
				};

		// (two literals, not a spread of the call where there is one: one is made for each value)
		if (call === undefined) {
			this.told({
				"file": file,
				"start": start,
				"end": end,
				"line": line,
				"name": name,
				"kind": kind,
				"value": value,
				"turns": turns,
				...origin
			});

			return origin && new Set([origin.id]);
		}

		const declaration = placeOf(call.function);

		this.told({
			"file": file,
			"start": start,
			"end": end,
			"line": line,
			"name": name,
			"kind": kind,
			"value": value,
			"call": {
				"id": call.id,
				"name": named(call.function, declaration, "function"),
				"file": declaration.file,
				"line": declaration.line,
				"start": declaration.start,
				"end": declaration.end
			},
			"turns": turns,
			...origin
		});

		return origin && new Set([origin.id]);
	}

	private impure(call: Calling, kind: Impure, what: string): void {
		const purity = this.purity.get(call.function);

		call.impure.add(kind);
		purity[kind] += 1;

		if (kind === "unwatched") {
			purity.unseen ??= what;
		} else {
			purity.first ??= { "kind": kind, "what": what };
		}
	}

	// A task waits on what it awaits, and is resumed as a job when that settles, as the language's await is. (arrows, as
	// each resumes this machine)
	private wait(task: Task, awaiting: { "frame": Frame; "value": unknown }): void {
		this.waiting.add(task);
		perform(this, promiseResolve(this, awaiting.value), {
			"fulfilled": (value) => {
				this.settle(task, awaiting.frame, { "value": value });
			},
			"rejected": (thrown) => {
				this.settle(task, awaiting.frame, { "thrown": thrown });
			}
		});
	}

	// An await in an async call that's still on its caller's stacks: its frames go on as a task of their own, waiting, and
	// the call's frame leaves its promise, so the caller runs on.
	private split(): void {
		const body = this.innermostBody();
		const call = this.frames[body - 1];

		if (call?.async === undefined) {
			return;
		}

		const { "capability": { promise, resolve, reject }, depth } = call.async;
		const task: Task = {
			"frames": this.frames.splice(body),
			"values": this.values.splice(depth),
			"resolve": resolve,
			"reject": reject
		};

		this.origins?.split(task.frames, promise);
		this.wait(task, this.awaiting);
		this.awaiting = undefined;
		this.leave(promise);
	}

	// A yield in a generator that runs in place: its frames go back to its own stacks, and the frame it ran above leaves
	// what it yielded, for what resumed it. (one run on stacks of its own stops them, in resume)
	private yieldInPlace(): void {
		const body = this.innermostBody();
		const call = this.frames[body - 1];

		if (call?.generator === undefined) {
			return;
		}

		const { task, depth } = call.generator;
		const { frame, value } = this.yielding;

		this.yielding = undefined;
		task.frames = this.frames.splice(body);
		task.values = this.values.splice(depth);
		task.yielded(value, frame);
		this.leave({ "value": value, "done": false });
	}

	// (where the innermost function's body is on the stack: the frame below it is its call's)
	private innermostBody(): number {
		let body = this.frames.length - 1;

		while (body > 0 && !isBody(this.frames[body].node)) {
			body -= 1;
		}

		return body;
	}

	// An async call's frame, once its function has returned what's on the stack.
	private returned(frame: Frame): void {
		const { "capability": { promise, resolve } } = frame.async;

		resolve(this.values.pop());
		this.leave(promise);
	}

	// (whether a timer set keeps the run going)
	private holding(): boolean {
		return Array.from(this.timers.values()).some((timer) => timer.holds);
	}

	// The host waits for a timer until it's due, or, while waits are skipped, until the next turn nothing else is left to do
	// on.
	private schedule(id: number, timer: Timer): void {
		if (this.skipping) {
			timer.cancel = () => undefined;
			this.tick();

			return;
		}

		timer.cancel = timer.wait(() => {
			this.fire(id, timer);
		}, Math.max(0, timer.due - this.clock));
	}

	// (the timer due next fires on the host's next turn, once the program's jobs have run)
	private tick(): void {
		this.ticking?.();
		this.ticking = soon(() => {
			this.ticking = undefined;

			const [next] = [...this.timers].toSorted(([one, first], [other, second]) => first.due - second.due || one - other);

			if (next !== undefined && this.holding()) {
				this.fire(...next);
			}
		}, 0);
	}

	// A timer fires: the clock moves to when it was due, and its callback is called. (what the program does once one has
	// fired, if it steps back past where it fired, it doesn't do again)
	private fire(id: number, timer: Timer): void {
		const { epoch } = this;

		if (!timer.every) {
			this.timers.delete(id);
		}

		this.clock = Math.max(this.clock, timer.due);
		Promise.resolve().then(() => {
			const returned = this.within(timer.context, () => Reflect.apply(timer.callback, undefined, timer.values) as unknown);

			this.ticks?.();

			return returned;
		}).then(() => {
			if (this.epoch !== epoch) {
				return;
			}

			if (timer.every && this.timers.get(id) === timer) {
				timer.due += timer.delay;
				this.schedule(id, timer);
			} else if (!this.holding()) {
				this.quieted?.resolve();
			} else if (this.skipping) {
				this.tick();
			}
		}, (error: unknown) => {
			this.untimely ??= { "error": error };
			this.quieted?.reject(error);
		});
	}

	// Each job is a microtask of the host's, which runs the machine's next, if there is one: a step back can take one away.
	private pump(): void {
		queueMicrotask(() => {
			const job = this.jobs.shift();

			if (job !== undefined && this.halted === undefined) {
				this.work(function() {
					job.run(...job.values);
				});
			}
		});
	}

	private settle(task: Task, frame: Frame, settled: Settled): void {
		this.waiting.delete(task);

		if (this.halted !== undefined) {
			return;
		}

		frame.value = settled;
		this.resume(task);
	}

	// The program ends with what nothing in it handled, as Node's process does.
	public crash(error: unknown): void {
		this.halt(new Halt("Nothing handled a rejection."), error);
	}

	// The program ends: no job or await of its own runs after, and no timer of its own fires.
	private halt(halt: Halt, error: unknown = halt): void {
		this.halted ??= halt;
		this.halting.reject(error);

		for (const id of [
			...this.timers.keys()
		]) {
			this.untimer(id);
		}
	}

	// (what a fork doesn't keep: a host's object, and what's reached only through it)
	private hold(value: unknown): void {
		if ((typeof value === "object" && value !== null) || typeof value === "function") {
			this.host.add(value);
		}
	}

	// The host's hook, as a statement starts, or a function's one expression does. A fork it returns is put back where the task's steps are taken, if the
	// program could be forked here and the fork is this task's.
	private started(node: ts.Node): void {
		const hook = isConcise(node)
			? this.entering
			: this.starting;

		if (hook === undefined || this.asked) {
			return;
		}

		const { file, line } = placeOf(node);
		const back = hook(file, line, this.here);

		if (back === undefined) {
			return;
		}

		const unforkable = this.unforkable();

		if (unforkable !== undefined) {
			throw new NotYet(unforkable);
		}

		throw new Rewind(back);
	}

	// A step back: the program is put back as it was at the fork, and the task it was taken in starts its statement
	// again. Its timers are set again, due when they were, a job queued since is dropped, and what the host settled since
	// is settled again.
	private rewind(fork: Fork): void {
		const pumped = this.jobs.length;

		for (const timer of this.timers.values()) {
			timer.cancel();
		}

		fork.restore();
		({ "seed": this.seed, "clock": this.clock, "timed": this.timed } = fork.state);
		this.epoch += 1;
		this.starts = undefined;

		for (let pending = pumped; pending < this.jobs.length; pending += 1) {
			this.pump();
		}

		resettle(this);

		for (const [id, timer] of this.timers) {
			this.schedule(id, timer);
		}

		if (!this.holding()) {
			this.quieted?.resolve();
		}

		const { task } = fork.state;

		this.resume(task, (machine) => {
			machine.started(task.frames.at(-1).node);
		});
	}

	// Why the program can't be forked where it is, if it can't yet: only a program running on its own is, with nothing
	// but its stacks to put back.
	private unforkable(): string | undefined {
		if (this.depth > 1 || this.nesting > 0) {
			return "Stepping back is not yet implemented in an async generator, an import() or a function native code called.";
		}

		const tasks = [
			this.task,
			...this.waiting,
			...[...this.generators].map((generator) => generator.task)
		];

		return tasks.some((task) => task.frames.some((frame) => frame.iterator !== undefined && !walking(frame.iterator)))
			? "Stepping back is not yet implemented in a for…of over anything but an array, a string or a generator of the program's."
			: undefined;
	}

	// Each call's function's name, and the frame of the statement it's running, or its one expression, which holds its
	// scope there.
	private running(): { "name"?: string; "frame": Frame }[] {
		const running: { "name"?: string; "frame": Frame }[] = [];
		let name: string | undefined;
		let statement: Frame | undefined;

		for (const frame of this.frames) {
			const { node } = frame;
			const body = isFunctionLike(node.parent) && (node.parent as ts.FunctionLikeDeclaration).body === node;

			if (body || isSourceFile(node)) {
				if (statement !== undefined) {
					running.push({ "name": name, "frame": statement });
				}

				name = body
					? (node.parent as ts.FunctionLikeDeclaration).name?.getText() ?? ""
					: undefined;
				statement = frame.call?.entered === true && isConcise(node)
					? frame
					: undefined;
			} else if (frame.async === undefined && counted(node as ts.Statement)) {
				statement = frame;
			}
		}

		if (statement !== undefined) {
			running.push({ "name": name, "frame": statement });
		}

		return running.toReversed();
	}
}
