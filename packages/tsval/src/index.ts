import type { Context, Covered, Load, Locate, Observed, Purity, Resolve, Settling, Starting, Statement, Tell, Throwing, Time, Without } from "./machine";
import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { Machine } from "./machine";
import { Origins } from "./origins";

export { Halt } from "./bindings";
export { standIn } from "./expressions";
export type { Fork } from "./fork";
export type { Branch, Call, Context, Here, Impure, Observed, Purity, Starting, Statement, Tell, Throwing, Told, ToldCall, Value, Visible, Waiting, Without } from "./machine";
export { timers } from "./timers";

// `effects` are the host's functions that do something to the world, as its console's, each by what to call it (D-12).
// `imports` are files run before the program, as Node's --import runs them, in its machine, so they share its modules.
// `ending` is called once nothing's left to wait on, and says whether the host then has more to, as a listener of beforeExit
// may have started.
// `lasts` is what the host still has the program waiting on once its module has run, as Node waits on what reads stdin.
// `told` is told each value as it's made (D-14).
// `starting` is told each statement as it starts, by its place, the same object each time: cheaper than `statement`, whose
// hook can stop the program.
// `ticks` runs Node's nextTick queue: called as each timer's callback returns, before the jobs it queued, as Node runs it.
// `entering` is called as `statement` is, as a function that's one expression starts it.
// `crashing` is given what ends the program with an error, for a host that hears of a rejection nothing handles.
// `place` is where a file's imports are found from, for one that isn't where it says it is, as node -e's code is.
// `settling` is what a package it loaded is still waiting on, as one that awaits at its top level is.
// `throwing` is told of each thing thrown, before anything takes it.
// `context` is what the host keeps for what the program does later, as AsyncLocalStorage's stores (D-23).
// `origins`, with `told`, has each value told say which it came from, and what's put in an object told too (F-226).
// `without` is the statements coverage counts that the program goes without, to see what notices (F-125).
export interface RunOptions extends Time { "globals"?: Record<string, unknown>; "load"?: Load; "resolve"?: Resolve; "locate"?: Locate; "settling"?: Settling; "statement"?: Statement; "entering"?: Statement; "starting"?: Starting; "told"?: Tell; "effects"?: Map<unknown, string>; "imports"?: string[]; "lasts"?: () => Promise<unknown> | undefined; "ending"?: () => boolean; "ticks"?: () => void; "skipping"?: (skip: (skips: boolean) => void) => void; "crashing"?: (crash: (error: unknown) => void) => void; "origins"?: boolean; "without"?: readonly Without[]; "place"?: (file: string) => string; "throwing"?: Throwing; "context"?: Context }

// By file, the lines its statements started on (from 0, as TypeScript counts them), how many times each of its statements
// did, what went through its sites (D-11) and how its functions' calls went (D-12), and what it threw, if it did.
export interface Run { "ran": Record<string, number[]>; "covered": Record<string, Covered>; "observed": Record<string, Observed>; "error"?: unknown }

// The program runs as a task, so a top-level await waits as a module's does: what it ran is said once it ends, and what
// it lasts on has settled. An async call it doesn't wait for may run on after.
export async function run(file: string, options: RunOptions = {}): Promise<Run> {
	const machine = new Machine(options["globals"] ?? {}, options["load"], { "now": options["now"], "seed": options["seed"] }, options["statement"], options["resolve"], options["effects"], options["entering"]);

	machine.told = options["told"];
	machine.origins = options["origins"] === true && options["told"] !== undefined
		? new Origins(machine)
		: undefined;
	machine.ticks = options["ticks"];
	machine.begun = options["starting"];
	machine.locate = options["locate"];
	machine.settling = options["settling"];
	machine.without = options["without"];
	machine.place = options["place"];
	machine.throwing = options["throwing"];
	machine.context = options["context"];
	// (the host hears of a rejection nothing handles, and says whether the program ends with it)
	options["crashing"]?.(function(error) {
		machine.crash(error);
	});
	// (Skip Waits, switched by the host as the run goes)
	options["skipping"]?.(function(skips) {
		machine.skipWaits(skips);
	});
	// (what a Halt rejects, so the run ends with it, whatever it was waiting on: first, so one that's settled already wins)
	const halting = machine.halting.promise;

	// (what the program's last timer did may have the host wait on something more, as one that ends a test has the host's
	// node:test start the next)
	async function lasting() {
		do {
			do {
				await options["lasts"]?.();
			} while (await machine.quiet());
		} while (options["ending"]?.() === true || await machine.quiet());
	}

	try {
		for (const each of [
			...options["imports"] ?? [],
			file
		]) {
			const module = machine.module(each.replaceAll("\\", "/"));

			machine.main = module;

			await Promise.race([
				halting,
				machine.spawn(function(started) {
					started.start(module);
				})
			]);
		}

		await Promise.race([
			halting,
			lasting()
		]);
		machine.ended();
	} catch (error) {
		return {
			"ran": machine.lines(),
			"covered": machine.covered(),
			"observed": machine.observed(),
			"error": error
		};
	}

	return {
		"ran": machine.lines(),
		"covered": machine.covered(),
		"observed": machine.observed()
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "tsval-"));
	const logged: unknown[][] = [];
	const console = {
		"log": (...values: unknown[]) => logged.push(values)
	};
	const at = (name: string) => path.join(folder, name).replaceAll("\\", "/");

	async function program(name: string, lines: string[]) {
		await fs.writeFile(at(name), lines.join("\n"));

		return at(name);
	}

	// (what ran, and what it threw: the tests of what went through a site are their own)
	function outcome({ ran, error }: Run) {
		return error === undefined
			? { "ran": ran }
			: { "ran": ran, "error": error };
	}

	try {
		assert.deepEqual(outcome(await run(await program("hello.ts", ["console.log(\"Hello from the editor.\");", "", "console.log(\"Goodbye.\");"]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("hello.ts")]: [0, 2]
			}
		});
		assert.deepEqual(logged, [
			["Hello from the editor."],
			["Goodbye."]
		]);

		// What ran before it threw still ran. (strict mode has no `with`, so it stays unbuilt)
		const { ran, error } = await run(await program("with.ts", ["console.log(\"Hello from the editor.\");", "with (Math) { PI; }"]), {
			"globals": { "console": console }
		});

		assert.deepEqual(ran, {
			[at("with.ts")]: [0, 1]
		});
		assert.equal((error as Error).message, "WithStatement is not yet implemented.");

		// A file that doesn't parse is refused where it's wrong, before anything that imports it runs.
		await program("add.ts", ["export function add((a: number, b: number) {", "\treturn a + b;", "}"]);

		const typo = await run(await program("sum.ts", ["import { add } from \"./add\";", "console.log(add(1, 2));"]), {
			"globals": { "console": console }
		});

		assert.deepEqual(typo.ran[at("sum.ts")] ?? [], []);
		assert.ok(typo.error instanceof SyntaxError && typo.error.message.endsWith(`(${at("add.ts")}:1:21)`));

		// A module's declarations: a `const` binds what it's given, and only statements count as ran, as the editor's
		// coverage counts them, not a function or an interface.
		logged.length = 0;
		assert.deepEqual((await run(await program("virtual-path.ts", [
			"const pattern = /^[a-z]+$/u;",
			"",
			"export function virtualUrl() {}",
			"",
			"interface VirtualPath {}",
			"console.log(pattern);"
		]), {
			"globals": { "console": console }
		})).ran, {
			[at("virtual-path.ts")]: [0, 5]
		});
		assert.deepEqual(logged, [
			[/^[a-z]+$/u]
		]);

		// Settings as workbench/workspace.ts makes them: `typeof` a name nothing declares, `&&` stopping at its left (so
		// `window.matchMedia` is never read), a conditional, and object and array literals.
		logged.length = 0;
		await run(await program("workspace.ts", [
			"const prefersDark = typeof window !== \"undefined\" && window.matchMedia(\"(prefers-color-scheme: dark)\").matches;",
			"console.log(prefersDark, { \"workbench.colorTheme\": prefersDark ? \"Default Dark+\" : \"Default Light+\", \"editor.fontSize\": 12, \"files.exclude\": { \"**/node_modules\": true } }, [{ \"key\": \"ctrl+d\" }]);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			[
				false,
				{
					"workbench.colorTheme": "Default Light+",
					"editor.fontSize": 12,
					"files.exclude": { "**/node_modules": true }
				},
				[
					{ "key": "ctrl+d" }
				]
			]
		]);

		// What went through each site, and which way each branch went (D-11): a parameter, a declaration, a `??`'s left and a
		// return, each with its values' tags and samples, and an `if`'s and a `??`'s arms.
		const labels = [
			"function label(name?: string) {",
			"\tconst shown = name ?? \"untitled\";",
			"\tif (shown.length > 10) {",
			"\t\treturn shown.slice(0, 10);",
			"\t}",
			"\treturn shown;",
			"}",
			"label(\"F-12\");",
			"label();",
			"label(\"src/editor/find/\");"
		];
		const { observed } = await run(await program("labels.ts", labels), {
			"globals": { "console": console }
		});
		const text = (start: number, end: number) => labels.join("\n").slice(start, end).split("\n")[0];

		assert.deepEqual(observed[at("labels.ts")].values.toSorted((one, other) => one.start - other.start).map(function({ start, end, ...site }) {
			return {
				"text": text(start, end),
				...site
			};
		}), [
			{
				"text": "name?: string",
				"seen": 3,
				"nullish": 1,
				"tags": { "string": 2, "undefined": 1 },
				"samples": ["F-12", "src/editor/find/"]
			},
			{
				"text": "shown = name ?? \"untitled\"",
				"seen": 3,
				"nullish": 0,
				"tags": { "string": 3 },
				"samples": ["F-12", "untitled", "src/editor/find/"]
			},
			{
				"text": "name ?? \"untitled\"",
				"seen": 3,
				"nullish": 1,
				"tags": { "string": 2, "undefined": 1 },
				"samples": ["F-12", "src/editor/find/"]
			},
			{
				"text": "return shown.slice(0, 10);",
				"seen": 1,
				"nullish": 0,
				"tags": { "string": 1 },
				"samples": ["src/editor"]
			},
			{
				"text": "return shown;",
				"seen": 2,
				"nullish": 0,
				"tags": { "string": 2 },
				"samples": ["F-12", "untitled"]
			}
		]);
		assert.deepEqual(observed[at("labels.ts")].branches.toSorted((one, other) => one.start - other.start).map(function({ start, end, arms }) {
			return {
				"text": text(start, end),
				"arms": arms
			};
		}), [
			{
				"text": "name ?? \"untitled\"",
				"arms": [1, 2]
			},
			{
				"text": "if (shown.length > 10) {",
				"arms": [1, 2]
			}
		]);

		// How each function's calls went (D-12): a write to what was there before a call began makes it impure, and each
		// caller it's older than, but not one to what the call made; and reading the clock or random numbers, the host's
		// console, and a function that isn't a built-in.
		const pure = [
			"let total = 0;",
			"const seen: number[] = [];",
			"function add(a: number, b: number) { const out = { \"sum\": a + b }; out.sum += 0; return out.sum; }",
			"function count() { total += 1; }",
			"function tally() { count(); }",
			"function remember(x: number) { seen.push(x); }",
			"function sortIt(xs: number[]) { xs.sort(); }",
			"function sorted(xs: number[]) { const copy = xs.slice(); copy.sort(); return copy; }",
			"function counter() { let n = 0; return () => { n += 1; return n; }; }",
			"function fill(target: Record<string, boolean>) { target.done = true; }",
			"function build() { const made = {}; fill(made); return made; }",
			"function stamp() { return Date.now() + Math.random(); }",
			"function say(text: string) { console.log(text); }",
			"function where(file: string) { return path.join(file, \"b\"); }",
			"add(1, 2); count(); tally(); remember(1); sortIt([3, 1]); sorted([2, 1]); build(); stamp(); say(\"x\"); where(\"a\");",
			"const tick = counter();",
			"tick();"
		];
		const { purity } = (await run(await program("pure.ts", pure), {
			"globals": {
				"console": console,
				"path": {
					"join": (one: string, other: string) => one + "/" + other
				}
			},
			"effects": new Map([
				[console.log, "console.log"]
			])
		})).observed[at("pure.ts")];
		const impurity = (count: number, impure: Partial<Purity> = {}) => ({
			"calls": count,
			"write": 0,
			"effect": 0,
			"nondeterministic": 0,
			"unwatched": 0,
			...impure
		});

		assert.deepEqual(Object.fromEntries(purity.map(({ start, end, ...each }) => [pure.join("\n").slice(start, end).split(" {")[0], each])), {
			"function add(a: number, b: number)": impurity(1),
			"function count()": impurity(2, {
				"write": 2,
				"first": { "kind": "write", "what": "total" }
			}),
			"function tally()": impurity(1, {
				"write": 1,
				"first": { "kind": "write", "what": "total" }
			}),
			"function remember(x: number)": impurity(1, {
				"write": 1,
				"first": { "kind": "write", "what": "push" }
			}),
			"function sortIt(xs: number[])": impurity(1, {
				"write": 1,
				"first": { "kind": "write", "what": "sort" }
			}),
			"function sorted(xs: number[])": impurity(1),
			"function counter()": impurity(1),
			"() =>": impurity(1, {
				"write": 1,
				"first": { "kind": "write", "what": "n" }
			}),
			"function fill(target: Record<string, boolean>)": impurity(1, {
				"write": 1,
				"first": { "kind": "write", "what": "done" }
			}),
			"function build()": impurity(1),
			"function stamp()": impurity(1, {
				"nondeterministic": 1,
				"first": { "kind": "nondeterministic", "what": "Date.now" }
			}),
			"function say(text: string)": impurity(1, {
				"effect": 1,
				"first": { "kind": "effect", "what": "console.log" }
			}),
			"function where(file: string)": impurity(1, { "unwatched": 1, "unseen": "join" })
		});

		// A call is a frame on tsval's own stack, not a recursion in JavaScript's, so a program can call itself deeper than
		// JavaScript could.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("deep.ts", [
			"const down = (n: number): number => (n === 0 ? 0 : down(n - 1));",
			"",
			"console.log(down(100000));"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("deep.ts")]: [0, 2]
			}
		});
		assert.deepEqual(logged, [
			[0]
		]);

		// As shared/fs-boundaries.ts keeps its tallies once per page, on the program's own global object: the language's
		// built-ins are there, and what the run is given.
		logged.length = 0;
		const globals: Record<string, unknown> = { "console": console };

		assert.deepEqual(outcome(await run(await program("boundaries.ts", [
			"const tallies = ((globalThis as Record<symbol, unknown>)[Symbol.for(\"editor.fs-boundaries\")] ??= new Map()) as Map<string, number>;",
			"const again = ((globalThis as Record<symbol, unknown>)[Symbol.for(\"editor.fs-boundaries\")] ??= new Map()) as Map<string, number>;",
			"",
			"console.log(tallies === again, tallies.size, 50_000, globalThis.Map === Map, Object.keys(globalThis));"
		]), {
			"globals": globals
		})), {
			"ran": {
				[at("boundaries.ts")]: [0, 1, 3]
			}
		});
		assert.deepEqual(logged, [
			[
				true,
				0,
				50_000,
				true,
				["console"]
			]
		]);
		assert.ok(globals[Symbol.for("editor.fs-boundaries") as unknown as string] instanceof Map);

		// As shared/hidden-timers.ts installs itself only where there's a Worker: a function with a block for its body, a
		// default for its parameter, and an `if` that returns early.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("timers.ts", [
			"function kind(realm: { \"Worker\"?: unknown } = globalThis): string {",
			"\tif (typeof window === \"undefined\" || realm.Worker === undefined) {",
			"\t\treturn \"none\";",
			"\t}",
			"",
			"\treturn \"worker\";",
			"}",
			"",
			"console.log(kind(), kind({ \"Worker\": 1 }));"
		]), {
			"globals": { "console": console, "window": {} }
		})), {
			"ran": {
				[at("timers.ts")]: [1, 2, 5, 8]
			}
		});
		assert.deepEqual(logged, [
			["none", "worker"]
		]);

		// As shared/workspace-changes.ts fills its table of mutations: `for…of` over entries, each taken apart.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("changes.ts", [
			"const MUTATIONS: Record<string, string> = {};",
			"",
			"for (const [method, type] of Object.entries({ \"mkdir\": \"added\", \"unlink\": \"deleted\" })) {",
			"\tMUTATIONS[method] = type;",
			"\tMUTATIONS[method + \"Sync\"] = type;",
			"}",
			"",
			"console.log(MUTATIONS);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("changes.ts")]: [0, 2, 3, 4, 7]
			}
		});
		assert.deepEqual(logged, [
			[
				{
					"mkdir": "added",
					"mkdirSync": "added",
					"unlink": "deleted",
					"unlinkSync": "deleted"
				}
			]
		]);

		// As app/tools/host.ts declares the error a tool throws to ask: a class, extending one of the language's.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("host.ts", [
			"export class Ask extends Error {",
			"\tpublic readonly ask: string;",
			"}",
			"",
			"console.log(typeof Ask);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("host.ts")]: [4]
			}
		});
		assert.deepEqual(logged, [
			["function"]
		]);

		// As the editor's coverage.ts test constructs node:module's SourceMap where a host has none: `new` on what isn't a
		// function throws Node's TypeError, which the program can catch.
		logged.length = 0;
		assert.equal((await run(await program("unconstructed.ts", [
			"const Missing: any = undefined;",
			"try {",
			"\tnew Missing();",
			"} catch (error) {",
			"\tconsole.log(error.constructor.name, error.message);",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["TypeError", "Missing is not a constructor"]
		]);

		// As the editor's npm/install.ts waits on a word another thread sets: SharedArrayBuffer and Atomics are the
		// language's.
		logged.length = 0;
		assert.equal((await run(await program("shared.ts", [
			"const word = new Int32Array(new SharedArrayBuffer(4));",
			"Atomics.store(word, 0, 7);",
			"console.log(Atomics.load(word, 0));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[7]
		]);

		// As the editor's npm/install.ts puts a stand-in XMLHttpRequest on the global: a class without a name is named for
		// where it's put, as an anonymous function is, and one put on a property is named nothing.
		logged.length = 0;
		assert.equal((await run(await program("anonymous.ts", [
			"const holder: Record<string, unknown> = {};",
			"holder.Request = class {",
			"\tpublic readonly sent = true;",
			"};",
			"const Named = class extends (holder.Request as new () => object) {};",
			"console.log((holder.Request as { \"name\": string }).name, Named.name, (new Named() as { \"sent\": boolean }).sent);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["", "Named", true]
		]);

		// A timer fires on the host's timer as it was when tsval loaded, whatever's been put in its place since: in the
		// editor, a program's global is the worker's, and the program's own almostnode, as runtime.ts's test makes one,
		// puts a setTimeout there that calls the program's.
		const { "setTimeout": hostSetTimeout } = globalThis;
		const { "timers": loaded } = await import("./timers");

		logged.length = 0;
		globalThis.setTimeout = function() {
			throw new Error("The host's replaced setTimeout was called.");
		} as unknown as typeof setTimeout;

		try {
			assert.equal((await run(await program("replaced.ts", [
				"setTimeout(function() {",
				"\tconsole.log(\"fired\");",
				"}, 1);"
			]), {
				"globals": { "console": console, ...loaded }
			})).error, undefined);
		} finally {
			globalThis.setTimeout = hostSetTimeout;
		}

		assert.deepEqual(logged, [
			["fired"]
		]);

		// As the editor's hidden-timers.ts test runs its clock's script: Function is the language's, so a function made with
		// `new Function` runs, as native code tsval doesn't step, and a function of the program's is one.
		logged.length = 0;
		assert.equal((await run(await program("constructed.ts", [
			"console.log(new Function(\"a\", \"return a + 1\")(1), (() => 1) instanceof Function);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[2, true]
		]);

		// As almostnode's runtime.ts runs a package's code: eval is the language's, so an indirect one runs in the global
		// scope, as native code. A direct one would see the caller's scope, which native code can't, so it isn't yet.
		logged.length = 0;
		assert.equal((await run(await program("evaluated.ts", [
			"const local = \"local\";",
			"console.log((0, eval)(\"typeof local\"), globalThis.eval(\"1 + 1\"));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["undefined", 2]
		]);
		assert.equal(((await run(await program("direct.ts", [
			"const local = \"local\";",
			"console.log(eval(\"local\"));"
		]), {
			"globals": { "console": console }
		})).error as Error).message, "A direct eval is not yet implemented.");

		// As observability's index.ts takes a worker's listeners back off its global: `delete` removes a property, by name
		// or by key, and is true, as it is for what isn't a property, or at a nullish `?.`. One that can't be removed
		// throws, as a module's strict code does.
		logged.length = 0;
		assert.equal((await run(await program("deletes.ts", [
			"const global: Record<string, unknown> = { \"addEventListener\": 1, \"removeEventListener\": 2, \"kept\": 3 };",
			"const missing: { \"listener\"?: number } | undefined = undefined;",
			"console.log(delete global.addEventListener, delete global[\"remove\" + \"EventListener\"], delete missing?.listener, delete (1 + 1), global);",
			"try {",
			"\tdelete Object.freeze({ \"frozen\": true }).frozen;",
			"} catch (error) {",
			"\tconsole.log(error.constructor.name);",
			"}"
		]), {
			"globals": { "console": console, "Object": Object }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				true,
				true,
				true,
				true,
				{ "kept": 3 }
			],
			["TypeError"]
		]);

		// As hub's index.ts declares Hub and RpcError: a class is a real constructor, so `new` and `instanceof` are the
		// language's, and a package can construct one. Its fields are put on `this` in order, before its constructor runs,
		// its methods and getters see `this`, as an arrow in them does, and a class extending another, the program's or one
		// of the language's, gets its `this` from `super(...)`, its own constructor's or the implicit one's.
		logged.length = 0;
		assert.deepEqual((await run(await program("hub.ts", [
			"class Counter {",
			"\tpublic readonly id: string;",
			"\tpublic tracer: string | undefined;",
			"\tprivate readonly seen = new Set<string>();",
			"\tprivate count = 0;",
			"",
			"\tpublic get counted(): number {",
			"\t\treturn this.count;",
			"\t}",
			"",
			"\tpublic constructor(options: { \"id\"?: string } = {}) {",
			"\t\tthis.id = options.id ?? \"counter-\" + this.count;",
			"\t}",
			"",
			"\tpublic add(name: string): () => void {",
			"\t\tthis.seen.add(name);",
			"\t\tthis.count += 1;",
			"",
			"\t\treturn () => {",
			"\t\t\tthis.seen.delete(name);",
			"\t\t};",
			"\t}",
			"",
			"\tpublic names(): string[] {",
			"\t\treturn [...this.seen];",
			"\t}",
			"}",
			"",
			"class Named extends Counter {}",
			"",
			"export class CountError extends Error {",
			"\tpublic readonly code: string;",
			"",
			"\tpublic constructor(code: string, message: string) {",
			"\t\tsuper(message);",
			"\t\tthis.name = \"CountError\";",
			"\t\tthis.code = code;",
			"\t}",
			"}",
			"",
			"const counter = new Counter();",
			"const remove = counter.add(\"a\");",
			"",
			"counter.add(\"b\");",
			"remove();",
			"console.log(counter.id, counter.counted, counter.names(), counter.tracer, Object.keys(counter), counter instanceof Counter);",
			"",
			"const named = new Named({ \"id\": \"named\" });",
			"",
			"console.log(named.id, named instanceof Named, named instanceof Counter, Named.name, Named.length);",
			"",
			"const error = new CountError(\"full\", \"Too many.\");",
			"",
			"console.log(error instanceof CountError, error instanceof Error, error.name, error.message, error.code, String(error), Object.keys(error));",
			"console.log(make(Counter).id, make(CountError, \"late\", \"Too late.\").code);",
			"",
			"try {",
			"\t(Counter as unknown as () => void)();",
			"} catch (thrown) {",
			"\tconsole.log((thrown as TypeError).message);",
			"}"
		]), {
			"globals": {
				"console": console,
				"make": (constructor: new (...values: unknown[]) => unknown, ...values: unknown[]) => Reflect.construct(constructor, values)
			}
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				"counter-0",
				2,
				["b"],
				undefined,
				["id", "tracer", "seen", "count"],
				true
			],
			["named", true, true, "Named", 0],
			[
				true,
				true,
				"CountError",
				"Too many.",
				"full",
				"CountError: Too many.",
				["code", "name"]
			],
			["counter-0", "late"],
			["Class constructor Counter cannot be invoked without 'new'"]
		]);

		// As almostnode's runtime.ts and lib's util/node/crypto.ts load shims declaring AsyncResource.bind, Readable.from and
		// PerformanceObserver.supportedEntryTypes: a static method is the class's own, and a static field is put on the class
		// once it's declared, in order, with the class as `this`.
		logged.length = 0;
		assert.deepEqual((await run(await program("perf-hooks.ts", [
			"class PerformanceObserver {",
			"\tpublic static supportedEntryTypes = [\"mark\", \"measure\"];",
			"\tpublic static first = this.supportedEntryTypes[0];",
			"",
			"\tpublic static bind<T>(fn: T): T {",
			"\t\treturn fn;",
			"\t}",
			"",
			"\tpublic static from(): PerformanceObserver {",
			"\t\treturn new this();",
			"\t}",
			"}",
			"",
			"console.log(PerformanceObserver.supportedEntryTypes, PerformanceObserver.first, PerformanceObserver.bind(() => \"bound\")(), PerformanceObserver.from() instanceof PerformanceObserver, Object.keys(PerformanceObserver), \"bind\" in PerformanceObserver.prototype);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["mark", "measure"],
				"mark",
				"bound",
				true,
				["supportedEntryTypes", "first"],
				false
			]
		]);

		// As almostnode's stream.ts gives a Readable [Symbol.asyncIterator]: a computed name is evaluated once, as the class
		// is defined, in order, and a symbol is the key itself, so `for await` reads what it yields.
		logged.length = 0;
		assert.deepEqual((await run(await program("readable.ts", [
			"let defined = 0;",
			"const field = \"made\";",
			"",
			"class Readable {",
			"\tpublic [field + (defined += 1)] = defined;",
			"",
			"\tpublic async *[Symbol.asyncIterator]() {",
			"\t\tyield \"a\";",
			"\t\tyield \"b\";",
			"\t}",
			"",
			"\tpublic [\"re\" + \"ad\"](): string {",
			"\t\treturn \"read\";",
			"\t}",
			"}",
			"",
			"const read = [];",
			"",
			"for await (const chunk of new Readable()) {",
			"\tread.push(chunk);",
			"}",
			"",
			"console.log(read, new Readable().read(), Object.keys(new Readable()), defined);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["a", "b"],
				"read",
				["made1"],
				1
			]
		]);

		// As observability's metrics.ts keeps samples by source in #bySource: a #name is the class's alone, set and read on
		// what it constructs, and not a property, and an object it didn't construct doesn't have it, as `#name in` says
		// (tsval's own bindings.ts asks it of a value).
		logged.length = 0;
		assert.deepEqual((await run(await program("metrics.ts", [
			"class Metrics {",
			"\treadonly #bySource = new Map<string, number[]>();",
			"\treadonly #keep: number;",
			"",
			"\tpublic constructor(keep: number) {",
			"\t\tthis.#keep = keep;",
			"\t}",
			"",
			"\tpublic add(source: string, value: number): void {",
			"\t\tconst kept = this.#bySource.get(source) ?? [];",
			"",
			"\t\tkept.push(value);",
			"",
			"\t\tif (kept.length > this.#keep) {",
			"\t\t\tkept.shift();",
			"\t\t}",
			"",
			"\t\tthis.#bySource.set(source, kept);",
			"\t}",
			"",
			"\tpublic sources(): string[] {",
			"\t\treturn [...this.#bySource.keys()];",
			"\t}",
			"",
			"\tpublic kept(source: string): number[] {",
			"\t\treturn this.#bySource.get(source);",
			"\t}",
			"",
			"\tpublic static is(value: object): boolean {",
			"\t\treturn #bySource in value;",
			"\t}",
			"}",
			"",
			"const metrics = new Metrics(2);",
			"",
			"for (const value of [1, 2, 3]) {",
			"\tmetrics.add(\"cpu\", value);",
			"}",
			"",
			"console.log(metrics.sources(), metrics.kept(\"cpu\"), Object.keys(metrics), Metrics.is(metrics), Metrics.is({}));",
			"",
			"try {",
			"\tMetrics.prototype.add.call({}, \"cpu\", 4);",
			"} catch (thrown) {",
			"\tconsole.log((thrown as TypeError).message);",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["cpu"],
				[2, 3],
				[],
				true,
				false
			],
			["Cannot read private member #bySource from an object whose class did not declare it"]
		]);

		// As almostnode's loopback WebSocket frames what it sends in #frame: a private method is called on what the class
		// constructs, there before its fields are, as a field's initializer can call it, and isn't a property, or written.
		logged.length = 0;
		assert.deepEqual((await run(await program("framed.ts", [
			"class Socket {",
			"\treadonly #sent: string[] = [];",
			"\treadonly #first = this.#frame(\"hello\");",
			"",
			"\tpublic send(data: string): void {",
			"\t\tthis.#frame(data);",
			"\t}",
			"",
			"\tpublic sent(): string[] {",
			"\t\treturn this.#sent;",
			"\t}",
			"",
			"\tpublic rewrite(): void {",
			"\t\t// @ts-expect-error -- A method can't be written, which is what's checked.",
			"\t\tthis.#frame = (): string => \"\";",
			"\t}",
			"",
			"\t#frame(data: string): string {",
			"\t\tthis.#sent.push(\"[\" + data + \"]\");",
			"",
			"\t\treturn data;",
			"\t}",
			"}",
			"",
			"const socket = new Socket();",
			"",
			"socket.send(\"ping\");",
			"console.log(socket.sent(), Object.keys(socket), \"#frame\" in Socket.prototype);",
			"",
			"try {",
			"\tsocket.rewrite();",
			"} catch (thrown) {",
			"\tconsole.log((thrown as TypeError).message);",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["[hello]", "[ping]"],
				[],
				false
			],
			["Private method '#frame' is not writable"]
		]);

		// As tsval's own purity test hands a program `{ "join": (one, other) => … }`, and names the call by it: an anonymous
		// function is named for where it's put, a variable, an assignment, a property or a field, as in Node.
		logged.length = 0;
		assert.deepEqual((await run(await program("names.ts", [
			"const path = { \"join\": (one: string) => one, \"split\": function() { return []; } };",
			"const arrow = (() => 3) as () => number;",
			"let later;",
			"later = () => 5;",
			"class Box { static made = () => 6; }",
			"console.log([path.join, path.split, arrow, later, Box.made].map((each) => each.name));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				[
					"join",
					"split",
					"arrow",
					"later",
					"made"
				]
			]
		]);

		// As tsval's own machine.ts takes `({ "fork": back } = error)` and promises.ts `({ then } = value)`: an object
		// pattern assigns each name what it takes, by its own name or the property it's under, and the rest to a spread,
		// and the assignment is what it took apart. A member takes it too, as machine.ts's
		// `({ "seed": this.seed } = fork.state)` does.
		logged.length = 0;
		assert.deepEqual((await run(await program("assigned.ts", [
			"let then: unknown;",
			"let back: unknown;",
			"let rest: unknown;",
			"const value = { \"then\": 1, \"fork\": 2, \"other\": 3 };",
			"const result = ({ then, \"fork\": back, ...rest } = value);",
			"const fork = { \"seed\": 0, \"clock\": 0 };",
			"",
			"({ \"seed\": fork.seed, \"other\": fork.clock } = value);",
			"console.log(then, back, rest, result === value, fork);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				1,
				2,
				{ "other": 3 },
				true,
				{ "seed": undefined, "clock": 3 }
			]
		]);

		// As tsval's own expressions.ts takes `[fn, receiver, values] = [...]`: an array pattern assigns each name the next
		// value its iterator gives, a hole skips one and a spread takes the rest, and an iterator it doesn't finish is closed.
		logged.length = 0;
		assert.deepEqual((await run(await program("taken.ts", [
			"let fn: unknown;",
			"let receiver: unknown;",
			"let rest: unknown;",
			"let closed = false;",
			"const values = [1, 2, 3, 4];",
			"const result = ([fn, , receiver, ...rest] = values);",
			"",
			"function* counting() {",
			"\ttry {",
			"\t\tyield 1;",
			"\t\tyield 2;",
			"\t} finally {",
			"\t\tclosed = true;",
			"\t}",
			"}",
			"",
			"console.log(fn, receiver, rest, result === values);",
			"[fn] = counting();",
			"console.log(fn, closed);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				1,
				3,
				[4],
				true
			],
			[1, true]
		]);

		// As tsval's own bindings.ts declares `function fn(this: unknown, ...values: unknown[])`: a `this` parameter is
		// TypeScript's, so it takes no argument and isn't counted in the function's length.
		logged.length = 0;
		assert.deepEqual((await run(await program("this.ts", [
			"function shout(this: { \"text\": string }, end: string) {",
			"\treturn this.text + end;",
			"}",
			"",
			"console.log(shout.call({ \"text\": \"hi\" }, \"!\"), [\"a\"].map(shout, { \"text\": \"b\" }), shout.length);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				"hi!",
				["ba"],
				1
			]
		]);

		// As tsval's own classes.ts makes a class a function that asks `new.target` whether `new` called it: a function the
		// host constructs sees what it constructed, an arrow in it sees the same, and a plain call sees undefined.
		logged.length = 0;
		assert.deepEqual((await run(await program("target.ts", [
			"function Made(this: { \"by\"?: unknown }) {",
			"\tthis.by = (() => new.target)();",
			"}",
			"",
			"function plain() {",
			"\treturn new.target;",
			"}",
			"",
			"const made = make(Made) as { \"by\": unknown };",
			"",
			"console.log(made.by === Made, made instanceof Made, plain());"
		]), {
			"globals": {
				"console": console,
				"make": (constructor: new () => unknown) => Reflect.construct(constructor, [])
			}
		})).error, undefined);
		assert.deepEqual(logged, [
			[true, true, undefined]
		]);

		// As site's tarballs.ts exports its Worker as `{ async fetch(request, env, context) { … } }`: an object's method is a
		// property like any other, named for it, and what it's called on is its `this`.
		logged.length = 0;
		assert.deepEqual((await run(await program("worker.ts", [
			"const worker = {",
			"\t\"name\": \"tarballs\",",
			"\tasync fetch(path: string): Promise<string> {",
			"\t\treturn this.name + path;",
			"\t},",
			"\tsized(path: string): number {",
			"\t\treturn path.length;",
			"\t}",
			"};",
			"",
			"console.log(await worker.fetch(\"/util\"), worker.fetch.name, Object.keys(worker), worker.sized(\"abc\"));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				"tarballs/util",
				"fetch",
				["name", "fetch", "sized"],
				3
			]
		]);

		// As bablr-language-ts's grammar writes its productions in m`…`: a tag is called with the site's strings, cooked and
		// raw, then what's substituted, and its strings are one frozen array however often the site runs, as a tag that
		// caches by them relies on. A tag that's a method has its object as `this`.
		logged.length = 0;
		assert.deepEqual((await run(await program("tagged.ts", [
			"const seen: TemplateStringsArray[] = [];",
			"",
			"function m(strings: TemplateStringsArray, ...values: unknown[]): string {",
			"\tseen.push(strings);",
			"",
			"\treturn strings.join(\"|\") + \" \" + values.join(\",\");",
			"}",
			"",
			"const grammar = {",
			"\t\"prefix\": \"TS\",",
			"\tt(strings: TemplateStringsArray): string {",
			"\t\treturn this.prefix + strings[0];",
			"\t}",
			"};",
			"",
			`console.log([1, 2].map((each) => m\`<Node \${each} '\\x3c' \${"/"}>\`), seen[0] === seen[1], Object.isFrozen(seen[0]), [...seen[0].raw], grammar.t\`Program\`, m\`plain\`);`
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["<Node | '<' |> 1,/", "<Node | '<' |> 2,/"],
				true,
				true,
				["<Node ", " '\\x3c' ", ">"],
				"TSProgram",
				"plain "
			]
		]);

		// As almostnode's runtime.ts hands a program `{ ...console, "Console": class Console { … } }`: a class expression is a
		// class like a declared one, and its name is bound only inside it.
		logged.length = 0;
		assert.deepEqual((await run(await program("shims.ts", [
			"const shims = {",
			"\t\"console\": {",
			"\t\t\"Console\": class Console {",
			"\t\t\tprivate readonly prefix: string;",
			"",
			"\t\t\tpublic constructor(prefix: string) {",
			"\t\t\t\tthis.prefix = prefix;",
			"\t\t\t}",
			"",
			"\t\t\tpublic static create(prefix: string): Console {",
			"\t\t\t\treturn new Console(prefix);",
			"\t\t\t}",
			"",
			"\t\t\tpublic log(text: string): string {",
			"\t\t\t\treturn this.prefix + text;",
			"\t\t\t}",
			"\t\t}",
			"\t}",
			"};",
			"const { Console } = shims.console;",
			"",
			"console.log(new Console(\"> \").log(\"ready\"), Console.name, Console.create(\"# \").log(\"made\"), typeof Console);",
			"",
			"const Shim = class Inner {",
			"\tpublic static readonly made = Inner.name;",
			"};",
			"",
			"console.log(Shim.name, Shim.made, typeof Inner);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				"> ready",
				"Console",
				"# made",
				"function"
			],
			["Inner", "Inner", "undefined"]
		]);

		// As lib's util/node/crypto.ts maps a hash's name with a switch: the first case strictly equal to what's switched
		// on runs, or else the default, wherever it is, and falls through each clause after it until a `break`, which leaves
		// only the switch, though it's in a loop. A `continue` in it goes on to the loop's next pass.
		logged.length = 0;
		assert.deepEqual((await run(await program("hashes.ts", [
			"function normalize(alg: string): string {",
			"\tswitch (alg.toUpperCase()) {",
			"\t\tcase \"SHA1\": return \"SHA-1\";",
			"\t\tcase \"SHA256\": return \"SHA-256\";",
			"\t\tdefault: return alg;",
			"\t}",
			"}",
			"",
			"const seen: string[] = [];",
			"",
			"for (const value of [1, 2, 3, 4, 5]) {",
			"\tswitch (value) {",
			"\t\tcase 1:",
			"\t\t\tseen.push(\"one\");",
			"\t\tcase 2: {",
			"\t\t\tseen.push(\"two\");",
			"\t\t\tbreak;",
			"\t\t}",
			"\t\tcase 3:",
			"\t\t\tcontinue;",
			"\t\tdefault:",
			"\t\t\tseen.push(\"other\");",
			"\t\tcase 5:",
			"\t\t\tconst tens = value * 10;",
			"",
			"\t\t\tseen.push(String(tens));",
			"\t}",
			"",
			"\tseen.push(\"after \" + value);",
			"}",
			"",
			"console.log(normalize(\"sha1\"), normalize(\"sha256\"), normalize(\"md5\"), seen);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				"SHA-1",
				"SHA-256",
				"md5",
				[
					"one",
					"two",
					"after 1",
					"two",
					"after 2",
					"other",
					"40",
					"after 4",
					"50",
					"after 5"
				]
			]
		]);

		// As bablr-language-ts's grammar extends ESNext's, with `...super.context` in a static field and
		// `super.Statement(args)` in a method: `super.name` is what the class it extends has, for a static member the base
		// class's own, and a method of it is called with this `this`, through an arrow too.
		logged.length = 0;
		assert.deepEqual((await run(await program("grammar.ts", [
			"class Atrivial {",
			"\tpublic static context = { \"assignables\": [\"Identifier\"] };",
			"\tpublic readonly name: string = \"es\";",
			"",
			"\tpublic statement(kind: string): string {",
			"\t\treturn this.name + \":\" + kind;",
			"\t}",
			"}",
			"",
			"class TypeScriptAtrivial extends Atrivial {",
			"\tpublic static override context = {",
			"\t\t...super.context,",
			"\t\t\"assignables\": [...super.context.assignables, \"Array\"]",
			"\t};",
			"",
			"\tpublic override readonly name: string = \"ts\";",
			"",
			"\tpublic override statement(kind: string): string {",
			"\t\tif (kind === \"type\") {",
			"\t\t\treturn \"type alias\";",
			"\t\t}",
			"",
			"\t\tconst inner = () => super.statement(kind);",
			"",
			"\t\treturn inner();",
			"\t}",
			"}",
			"",
			"const grammar = new TypeScriptAtrivial();",
			"",
			"console.log(TypeScriptAtrivial.context, Atrivial.context, grammar.statement(\"type\"), grammar.statement(\"if\"));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				{
					"assignables": ["Identifier", "Array"]
				},
				{
					"assignables": ["Identifier"]
				},
				"type alias",
				"ts:if"
			]
		]);

		// As packages/backlog/src/index.ts is only what its files export: a re-export is the other file's binding.
		logged.length = 0;
		await program("records.ts", ["export const nextId = (ids: number[]): number => ids.length + 1;"]);
		await program("backlog.ts", [
			"export { nextId } from \"./records\";",
			"export type { Feature } from \"./records\";"
		]);
		assert.deepEqual(outcome(await run(await program("uses-backlog.ts", [
			"import { nextId } from \"./backlog\";",
			"",
			"console.log(nextId([1, 2]));"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("records.ts")]: [0],
				[at("uses-backlog.ts")]: [2]
			}
		});
		assert.deepEqual(logged, [
			[3]
		]);

		// As theme/src/stitches.ts imports sheet.js and web-awesome.ts, and sheet.js imports web-awesome.ts too: what a module
		// imports runs before it, even where another file imported it first.
		logged.length = 0;
		await program("web-awesome.ts", ["export const layers = \"@layer wa-base;\";"]);
		await program("sheet.ts", ["import { layers } from \"./web-awesome\";", "", "export const sheet = layers + \" @layer app;\";"]);
		assert.deepEqual(outcome(await run(await program("stitches.ts", [
			"import { sheet } from \"./sheet\";",
			"import { layers } from \"./web-awesome\";",
			"",
			"console.log(sheet, layers);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("web-awesome.ts")]: [0],
				[at("sheet.ts")]: [2],
				[at("stitches.ts")]: [3]
			}
		});
		assert.deepEqual(logged, [
			["@layer wa-base; @layer app;", "@layer wa-base;"]
		]);

		// As packages/editor/shell/git-clone.ts takes a request apart, defaults and all, and spreads in what it sends: a
		// pattern binds what its value holds, by name or in order, and a spread copies or passes on all that's in it.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("request.ts", [
			"const request = ({ url, method = \"GET\", headers = {}, body }: Record<string, unknown>) => ({ url, method, headers, ...body === undefined ? {} : { \"body\": body } });",
			"const { method, ...rest } = request({ \"url\": \"/repos\", \"body\": null });",
			"const [first, , ...others] = [method, rest.url, ...[rest.body, rest.headers]];",
			"const largest = (...values: number[]) => Math.max(...values, 0);",
			"console.log(first, others, largest(2, 7, 3));"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("request.ts")]: [0, 1, 2, 3, 4]
			}
		});
		assert.deepEqual(logged, [
			[
				"GET",
				[null, {}],
				7
			]
		]);

		// As debug-mcp's tools each export a default, and hub's index is `export *` of its files: a default is the module's
		// as any export is, a re-export is read where it's from, and a module exports a binding under another name.
		logged.length = 0;
		await program("tool-logs.ts", ["export default ({ store }: { \"store\": string[] }) => store.length;"]);
		await program("log.ts", ["const log = (message: string) => message;", "", "export { log, log as write };"]);
		await program("barrel.ts", ["export * from \"./log\";", "export { default as logs } from \"./tool-logs\";"]);
		assert.deepEqual(outcome(await run(await program("tools.ts", [
			"import logs from \"./tool-logs\";",
			"import { write, logs as again } from \"./barrel\";",
			"import * as all from \"./barrel\";",
			"",
			"console.log(logs({ \"store\": [\"a\", \"b\"] }), write(\"hi\"), again === logs, Object.keys(all));"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("tool-logs.ts")]: [0],
				[at("log.ts")]: [0],
				[at("tools.ts")]: [4]
			}
		});
		assert.deepEqual(logged, [
			[
				2,
				"hi",
				true,
				["log", "logs", "write"]
			]
		]);

		// As packages/api/src/queue.ts works out its weeks, and a tally counts what it's seen: the language's operators, and
		// assignment to a name, a property or an element, compound, logical, and by `++` and `--`.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("tally.ts", [
			"const WEEK = 7 * 86_400_000;",
			"let seen = 0;",
			"const counts: Record<string, number> = {};",
			"for (const name of [\"a\", \"b\", \"a\"]) {",
			"counts[name] = (counts[name] ?? 0) + 1;",
			"seen += 1;",
			"}",
			"const state = { \"last\": undefined as string | undefined };",
			"state.last ??= \"b\";",
			"let flag = seen > 2 && !(\"c\" in counts);",
			"flag ||= false;",
			"console.log(WEEK / 86_400_000, counts, seen++, seen, --seen, state.last, flag, 7 % 4, 2 <= 1, void 0);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("tally.ts")]: [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11]
			}
		});
		assert.deepEqual(logged, [
			[
				7,
				{ "a": 2, "b": 1 },
				3,
				4,
				3,
				"b",
				true,
				3,
				false,
				undefined
			]
		]);

		// As packages/theme's styles key their rules and packages/api/src/account.ts pages through its rows: computed names,
		// `satisfies` and `<T>`, `for`, `while` and `do`, and `throw`, which ends the run. Each pass of a `for` has its own
		// `let`, so what a pass's closure reads is that pass's.
		logged.length = 0;
		const paged = await run(await program("pages.ts", [
			"const SELECTOR = \"&:hover\";",
			"const rules = { [SELECTOR]: { \"color\": \"red\" }, [\"gap\"]: 2 } satisfies Record<string, unknown>;",
			"const later: (() => number)[] = [];",
			"for (let page = 0; page < 3; page++) {",
			"later.push(() => page);",
			"}",
			"let left = 2;",
			"while (left > 0) {",
			"left -= 1;",
			"}",
			"do {",
			"left += 5;",
			"} while (left < 3);",
			"console.log(rules, later.map((each) => each()), <number>left);",
			"throw new Error(\"Out of pages.\");",
			"console.log(\"unreached\");"
		]), {
			"globals": { "console": console }
		});

		assert.deepEqual(paged.ran, {
			[at("pages.ts")]: [0, 1, 2, 3, 4, 6, 7, 8, 10, 11, 13, 14]
		});
		assert.equal((paged["error"] as Error).message, "Out of pages.");
		assert.deepEqual(logged, [
			[
				{
					"&:hover": { "color": "red" },
					"gap": 2
				},
				[0, 1, 2],
				5
			]
		]);

		// As packages/hub's routing skips the link a message came from: `continue` leaves what's left of the pass, and each
		// kind of loop goes on to its next.
		logged.length = 0;
		const skipped = await run(await program("skip.ts", [
			"const kept: unknown[] = [];",
			"for (const link of [\"from\", \"a\", \"b\"]) {",
			"if (link === \"from\") {",
			"continue;",
			"}",
			"kept.push(link);",
			"}",
			"for (let index = 0; index < 3; index++) {",
			"if (index === 1) { continue; }",
			"kept.push(index);",
			"}",
			"let left = 3;",
			"while (left > 0) {",
			"left -= 1;",
			"if (left === 1) { continue; }",
			"kept.push(left);",
			"}",
			"do {",
			"left += 1;",
			"if (left < 3) { continue; }",
			"kept.push(left);",
			"} while (left < 3);",
			"console.log(kept);"
		]), {
			"globals": { "console": console }
		});

		assert.equal(skipped["error"], undefined);
		assert.deepEqual(logged, [
			[
				["a", "b", 0, 2, 2, 0, 3]
			]
		]);

		// As hub's routing wires a message to the first link that wants it: `break` leaves the loop, and a `for…of` closes
		// what it iterates.
		logged.length = 0;
		const broken = await run(await program("first.ts", [
			"const seen: unknown[] = [];",
			"let at = 0;",
			"const links = { [Symbol.iterator]: () => ({",
			"\"next\": () => ({ \"value\": at++, \"done\": false }),",
			"\"return\": function() { seen.push(\"closed\"); return { \"done\": true }; }",
			"}) };",
			"for (const link of links) {",
			"if (link === 2) {",
			"break;",
			"}",
			"seen.push(link);",
			"}",
			"let count = 0;",
			"while (true) {",
			"count += 1;",
			"if (count === 3) { break; }",
			"}",
			"console.log(seen, count);"
		]), {
			"globals": { "console": console }
		});

		assert.equal(broken["error"], undefined);
		assert.deepEqual(logged, [
			[
				[0, 1, "closed"],
				3
			]
		]);

		// As tsval's own purity.ts finds the typed arrays' prototype: every global the language has is the program's.
		logged.length = 0;
		await run(await program("typed.ts", [
			"console.log(Object.getPrototypeOf(Int8Array).name, new Float64Array(2).length);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			["TypedArray", 2]
		]);

		// As tsval's machine.ts seeds its random numbers below `2 ** 32`.
		logged.length = 0;
		await run(await program("seed.ts", [
			"console.log(2 ** 32);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			[4294967296]
		]);

		// As a page's script finds its root (`document.querySelector("#app")!`): a non-null assertion is its expression's value.
		logged.length = 0;
		await run(await program("root.ts", [
			"const found = [1, 2, 3].find((each) => each > 1)!;",
			"console.log(found);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			[2]
		]);

		// A callback that calls itself is named, as CLAUDE.md asks: its name is its own, not the module's.
		logged.length = 0;
		await run(await program("poll.ts", [
			"let polls = 0;",
			"const poll = function again(times: number): number {",
			"polls += 1;",
			"return times === 0 ? polls : again(times - 1);",
			"};",
			"console.log(poll(2), typeof again);"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			[3, "undefined"]
		]);

		// As packages/api's scripts await their pages: an async function runs to its first await, and its caller goes on
		// meanwhile; a top-level await waits for it, as a module's does; one that rejects throws where it's awaited.
		logged.length = 0;
		const awaited = await run(await program("rows.ts", [
			"const order: string[] = [];",
			"async function fetchRows(page: number): Promise<number[]> {",
			"order.push(\"asked \" + page);",
			"const rows = await Promise.resolve([page, page + 1]);",
			"order.push(\"got \" + page);",
			"return rows;",
			"}",
			"const first = fetchRows(1);",
			"order.push(\"asked first\");",
			"const rows = [...await first, ...await fetchRows(3)];",
			"const failed = await (async () => { throw new Error(\"No more rows.\"); })().catch((error: Error) => error.message);",
			"console.log(rows, order, failed);",
			"await Promise.reject(new Error(\"Out of rows.\"));",
			"console.log(\"unreached\");"
		]), {
			"globals": { "console": console }
		});

		assert.deepEqual(awaited.ran, {
			[at("rows.ts")]: [0, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]
		});
		assert.equal((awaited["error"] as Error).message, "Out of rows.");
		assert.deepEqual(logged, [
			[
				[1, 2, 3, 4],
				[
					"asked 1",
					"asked first",
					"got 1",
					"asked 3",
					"got 3"
				],
				"No more rows."
			]
		]);

		// Each value is told as it's made, with the call it's in and the turn of the loop around it there, which is what
		// the Margin draws a column per turn by (D-14).
		const told: unknown[] = [];

		await run(await program("told.ts", [
			"function double(n: number) {",
			"\treturn n * 2;",
			"}",
			"for (const n of [1, 2]) {",
			"\tconst twice = double(n);",
			"}"
		]), {
			"told": function({ name, value, line, call, turns }) {
				told.push([
					name,
					value,
					line,
					call?.id,
					call?.name,
					turns
				]);
			}
		});
		assert.deepEqual(told, [
			["n", 1, 0, 1, "double", []],
			["return", 2, 1, 1, "double", []],
			[
				"twice",
				2,
				4,
				undefined,
				undefined,
				[0]
			],
			["n", 2, 0, 2, "double", []],
			["return", 4, 1, 2, "double", []],
			[
				"twice",
				4,
				4,
				undefined,
				undefined,
				[1]
			]
		]);

		// A program's async work runs in the machine's queue, each job in its turn among the host's, as Node runs one queue:
		// the host's microtask, queued after `c1`, runs before `b1`. (`second()` is called in the last line, once `third`
		// has queued its job) Its time and random numbers are the machine's, so a run at the same time with the same seed
		// runs the same way (D-4).
		const turns = await program("turns.ts", [
			"const order: string[] = [];",
			"const first = Promise.resolve().then(() => { order.push(\"a1\"); }).then(() => { order.push(\"a2\"); });",
			"async function second() { order.push(\"b0\"); await null; order.push(\"b1\"); await null; order.push(\"b2\"); }",
			"const third = new Promise((resolve) => { resolve(1); }).finally(() => { order.push(\"c1\"); });",
			"queueMicrotask(() => { order.push(\"host\"); });",
			"await Promise.all([first, second(), third]);",
			"console.log([...order], Date.now(), new Date().getTime(), [Math.random(), Math.random()]);"
		]);
		const time = {
			"now": Date.UTC(2026, 11, 4),
			"seed": 7
		};

		logged.length = 0;

		for (const _ of [1, 2]) {
			assert.equal((await run(turns, {
				"globals": { "console": console, "queueMicrotask": queueMicrotask },
				...time
			})).error, undefined);
		}

		assert.deepEqual(logged[0].slice(0, 3), [
			[
				"b0",
				"a1",
				"c1",
				"host",
				"b1",
				"a2",
				"b2"
			],
			time.now,
			time.now
		]);
		assert.deepEqual(logged[1], logged[0]);

		// A timer's ticks run as its callback returns, before the jobs it queued, as Node runs its nextTick queue: an
		// immediate's too.
		const ticked: (() => void)[] = [];

		logged.length = 0;
		assert.equal((await run(await program("ticks.ts", [
			"const order: string[] = [];",
			"await new Promise((resolve) => {",
			"\tsetTimeout(() => {",
			"\t\tPromise.resolve().then(() => { order.push(\"timer's job\"); });",
			"\t\tnextTick(() => { order.push(\"timer's tick\"); });",
			"\t\tsetImmediate(() => {",
			"\t\t\tPromise.resolve().then(() => { order.push(\"immediate's job\"); }).then(resolve);",
			"\t\t\tnextTick(() => { order.push(\"immediate's tick\"); });",
			"\t\t});",
			"\t}, 1);",
			"});",
			"console.log(order);"
		]), {
			"globals": {
				"console": console,
				...(await import("./timers")).timers,
				"nextTick": function(callback: () => void) {
					ticked.push(callback);
				}
			},
			"ticks": function() {
				for (const callback of ticked.splice(0)) {
					callback();
				}
			}
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				[
					"timer's tick",
					"timer's job",
					"immediate's tick",
					"immediate's job"
				]
			]
		]);

		// A built-in reached through call, apply or bind is the machine's too: the run's clock, and a promise's `then`,
		// whose job runs in the machine's queue, in its turn.
		logged.length = 0;
		assert.equal((await run(await program("reached.ts", [
			"const order: string[] = [];",
			"",
			"Promise.prototype.then.call(Promise.resolve(), () => { order.push(\"then\"); });",
			"queueMicrotask(() => { order.push(\"host\"); });",
			"await null;",
			"await null;",
			"console.log(Date.now.bind(Date)(), Date.now.call(Date), Date.now.apply(Date, []), order);"
		]), {
			"globals": { "console": console, "queueMicrotask": queueMicrotask },
			...time
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				time.now,
				time.now,
				time.now,
				["then", "host"]
			]
		]);
		assert.notEqual((logged[0][3] as number[])[0], (logged[0][3] as number[])[1]);

		// Waiting on a promise of the host's, the run's clock catches up with the host's time from where it began, as the
		// time a package reads has passed for the program too: the API's two-factor test makes a code the Worker checks
		// (D-26). (the run's own timer holds it until the host's has fired, and fires after)
		const { timers } = await import("./timers");

		logged.length = 0;
		assert.equal((await run(await program("caught-up.ts", [
			"const before = Date.now();",
			"",
			"setTimeout(() => undefined, 1000);",
			"await later();",
			"console.log(Date.now() - before);"
		]), {
			"globals": {
				"console": console,
				...timers,
				"later": async () => new Promise(function(resolve) {
					timers.setTimeout(resolve, 60);
				})
			},
			...time
		})).error, undefined);
		assert.ok((logged[0][0] as number) >= 50, `the clock moved ${String(logged[0][0])} ms`);

		// A function or class of the program's, as a string, is its source, as Node's is: a page's evaluate runs it so.
		logged.length = 0;
		assert.equal((await run(await program("source.mjs", [
			"const add = (a, b) => a + b;",
			"class Point {}",
			"",
			"console.log(String(add), String(Point));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged[0], ["(a, b) => a + b", "class Point {}"]);

		// An object's get and set are one property, read and written through its `this`.
		logged.length = 0;
		assert.equal((await run(await program("accessors.ts", [
			"const box = {",
			"\tkept: 1,",
			"\tget doubled() { return this.kept * 2; },",
			"\tset doubled(value) { this.kept = value / 2; }",
			"};",
			"",
			"box.doubled = 10;",
			"console.log(box.kept, box.doubled, Object.keys(box));"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged[0], [
			5,
			10,
			["kept", "doubled"]
		]);

		// tsval counts the statements almostnode's instrumenter counts (D-2), so a run's lines and an instrumented module's
		// merge in reach.json. Run to its end, a program's lines are every statement the instrumenter puts a counter on.
		const { instrument } = await import("almostnode/instrument");
		const ts = (await import("typescript")).default;
		const shapes = await program("shapes.ts", [
			"interface Shape { \"sides\": number }",
			"type Name = string;",
			"declare const ambient: number;",
			"const shapes: Shape[] = [{ \"sides\": 3 }];",
			"function area(shape: Shape): number {",
			"\treturn shape.sides * 2;",
			"}",
			"for (const shape of shapes) {",
			"\tif (shape.sides > 2) {",
			"\t\tconsole.log(area(shape));",
			"\t}",
			"}",
			"export default area(shapes[0]);"
		]);
		const { before, sites } = instrument();

		ts.transform(ts.createSourceFile(shapes, fs.readFileSync(shapes), ts.ScriptTarget.Latest, true), [before]);

		const shaped = await run(shapes, {
			"globals": { "console": console }
		});

		assert.deepEqual(shaped.ran[shapes], sites().map((site) => site.start[0]));

		// Each statement is said where the instrumenter has it, with how many times it started: the function's twice, called
		// in the loop and by the export.
		assert.deepEqual(shaped.covered[shapes].statements, sites().map((site) => ({
			"start": site.start,
			"end": site.end,
			"count": site.start[0] === 5
				? 2
				: 1
		})));

		// And one that didn't, beside one on its line that did, with 0.
		const passed = await program("passed.ts", ["if (Math.abs(0) > 1) console.log(\"never\");"]);

		assert.deepEqual((await run(passed, {
			"globals": { "console": console }
		})).covered[passed], {
			"source": "if (Math.abs(0) > 1) console.log(\"never\");",
			"statements": [
				{
					"start": [0, 0],
					"end": [0, 42],
					"count": 1
				},
				{
					"start": [0, 21],
					"end": [0, 42],
					"count": 0
				}
			]
		});

		// A package is the host's to load, by its specifier and the file importing it: tsval binds what it exports.
		logged.length = 0;
		const asked: string[][] = [];
		const nodePath = await import("node:path");

		assert.deepEqual(outcome(await run(await program("packages.ts", [
			"import path, { join } from \"node:path\";",
			"import * as tallies from \"tallies\";",
			"",
			"console.log(join(\"a\", \"b\"), path.basename(\"a/b.ts\"), tallies.size);"
		]), {
			"globals": { "console": console },
			"load": function(specifier, from) {
				asked.push([specifier, from]);

				return specifier === "node:path"
					? nodePath
					: { "size": 2 };
			}
		})), {
			"ran": {
				[at("packages.ts")]: [3]
			}
		});
		assert.deepEqual(logged, [
			[
				nodePath.join("a", "b"),
				"b.ts",
				2
			]
		]);
		assert.deepEqual(asked, [
			[
				"node:path",
				at("packages.ts")
			],
			[
				"tallies",
				at("packages.ts")
			]
		]);

		// A CommonJS package's namespace has `default` as all it exports, as Node's does, even where it exports a `default`
		// of its own.
		logged.length = 0;
		const legacy = { "default": "own", "named": 1 };

		assert.equal((await run(await program("legacy.ts", [
			"import * as legacy from \"legacy\";",
			"",
			"console.log(legacy.default.default, legacy.named);"
		]), {
			"globals": { "console": console },
			"load": () => legacy
		})).error, undefined);
		assert.deepEqual(logged, [
			["own", 1]
		]);

		// A package still loading, as one that awaits at its top level is, is waited for: by a module that imports it, before its
		// first statement, and by an import() of it. What it throws is what they throw.
		logged.length = 0;
		const slow: Record<string, { "exports": { "__esModule": boolean; "word"?: string }; "settling": Promise<void> }> = {};
		const loading = await run(await program("slow.ts", [
			"import { word } from \"slow\";",
			"",
			"console.log(word, (await import(\"later\")).word);",
			"",
			"await import(\"broken\").catch((error) => { console.log(error.message); });"
		]), {
			"globals": { "console": console },
			"load": function(specifier) {
				const exports: { "__esModule": boolean; "word"?: string } = { "__esModule": true };

				slow[specifier] ??= {
					"exports": exports,
					"settling": new Promise(function(resolve, reject) {
						setTimeout(function() {
							if (specifier === "broken") {
								reject(new Error("It broke."));
							}

							exports.word = specifier;
							resolve();
						}, 5);
					})
				};

				return slow[specifier].exports;
			},
			"settling": (specifier) => slow[specifier].settling
		});

		assert.equal(loading.error, undefined);
		assert.deepEqual(logged, [
			["slow", "later"],
			["It broke."]
		]);

		// A CommonJS file has require, module and exports, as Node's has: another's exports, a package's and a .json file's, each
		// run once, and what an ES module imports of one is its exports, with `default` all of them.
		logged.length = 0;
		await program("numbers.cjs", ["console.log(\"once\");", "exports.two = 2;", "exports.later = () => require(\"./cycle.cjs\").name;"]);
		await program("cycle.cjs", [
			"const { later } = require(\"./numbers.cjs\");",
			"",
			"module.exports = class Cycle {};",
			"module.exports.said = later();"
		]);
		await program("data.json", ["{ \"three\": 3 }"]);

		const required = await run(await program("plain.js", [
			"const { two } = require(\"./numbers\");",
			"const { basename } = require(\"node:path\");",
			"",
			"console.log(two, require(\"./data\").three, require(\"./cycle.cjs\").said, basename(__filename), require.main === module, this === exports);",
			"",
			"try {",
			"	require(\"./nowhere\");",
			"} catch (error) {",
			"	console.log(error.code);",
			"}"
		]), {
			"globals": { "console": console },
			"load": () => nodePath
		});

		assert.equal(required.error, undefined);
		assert.deepEqual(logged, [
			["once"],
			[2, 3, "Cycle", "plain.js", true, true],
			["MODULE_NOT_FOUND"]
		]);
		assert.deepEqual(required.ran[at("numbers.cjs")], [0, 1, 2]);
		logged.length = 0;
		assert.equal((await run(await program("imports-one.ts", ["import numbers, { two } from \"./numbers.cjs\";", "", "console.log(two, numbers.two, typeof (await import(\"./numbers.cjs\")).default.later);"]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["once"],
			[2, 2, "function"]
		]);

		// A data: URL is a module of its own text, as the editor's page-stops.ts test imports one, percent-encoded or
		// base64, and its import.meta.url is the URL.
		logged.length = 0;
		assert.equal((await run(await program("data.ts", [
			"const encoded = \"data:text/javascript,\" + encodeURIComponent(\"export const said = \\\"encoded\\\"; export const at = import.meta.url.slice(0, 5);\");",
			"const { said, at } = await import(encoded);",
			"const { \"default\": based } = await import(\"data:text/javascript;base64,\" + btoa(\"export default 'based';\"));",
			"console.log(said, at, based);"
		]), {
			"globals": { "console": console, "btoa": btoa }
		})).error, undefined);
		assert.deepEqual(logged, [
			["encoded", "data:", "based"]
		]);

		// A file imported with a query, as the editor's evidence-runtime.ts imports its realm's `?script` for Vite, is the file,
		// as Node finds it.
		logged.length = 0;
		await program("realm.ts", [
			"export const realm = \"counted\";"
		]);
		assert.equal((await run(await program("queried.ts", [
			"const { realm } = await import(\"./realm.ts?raw\");",
			"console.log(realm);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["counted"]
		]);

		// A package the host says is the program's own, as one of its repository is, runs as the program does: stepped,
		// and its lines counted.
		logged.length = 0;
		await program("tallies.ts", ["export const size = 2;"]);
		assert.deepEqual(outcome(await run(await program("own.ts", [
			"import { size } from \"tallies\";",
			"",
			"console.log(size);"
		]), {
			"globals": { "console": console },
			"resolve": (specifier) => (specifier === "tallies"
				? at("tallies.ts")
				: undefined)
		})), {
			"ran": {
				[at("tallies.ts")]: [0],
				[at("own.ts")]: [2]
			}
		});
		assert.deepEqual(logged, [
			[2]
		]);

		// As a file in the editor asks isEntry(import.meta) whether it was run: its import.meta says where it is.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("meta.ts", [
			"console.log(import.meta.url, import.meta.filename, import.meta.dirname, import.meta === import.meta);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("meta.ts")]: [0]
			}
		});
		assert.deepEqual(logged, [
			[
				url.pathToFileURL(at("meta.ts")).href,
				at("meta.ts"),
				path.posix.dirname(at("meta.ts")),
				true
			]
		]);

		// As an inline test imports what only it uses, as backlog's load.ts imports node:assert and ./repo: a package is
		// what the host loads, and a module of the program's runs when it's imported, its namespace what the promise has.
		// A CommonJS package's namespace has its names and, as `default`, all it exports, as capabilities' typed.ts takes
		// `(await import("typescript")).default`.
		logged.length = 0;
		await program("repo.ts", ["export const files = 3;"]);

		const typescript = { "version": "6.0.3" };

		assert.deepEqual(outcome(await run(await program("inline.ts", [
			"const { strict } = await import(\"node:assert\");",
			"const { files } = await import(\"./repo\");",
			"const loaded = await import(\"typescript\");",
			"",
			"console.log(strict === assert, files, loaded.default === typescript, loaded.version);"
		]), {
			"globals": { "console": console, "assert": assert, "typescript": typescript },
			"load": (specifier) => (specifier === "node:assert"
				? { "strict": assert }
				: typescript)
		})), {
			"ran": {
				[at("inline.ts")]: [0, 1, 2, 4],
				[at("repo.ts")]: [0]
			}
		});
		assert.deepEqual(logged, [
			[
				true,
				3,
				true,
				"6.0.3"
			]
		]);

		// import.meta.resolve asks the host where a specifier is, and says it as a URL, as the editor's build/eslint.ts finds
		// TypeScript's folder.
		logged.length = 0;
		assert.equal((await run(await program("located.ts", [
			"console.log(import.meta.resolve(\"typescript/package.json\"), import.meta.resolve(\"node:fs\"));"
		]), {
			"globals": { "console": console },
			"locate": (specifier) => (specifier === "node:fs"
				? "fs"
				: at(specifier))
		})).error, undefined);
		assert.deepEqual(logged, [
			[url.pathToFileURL(at("typescript/package.json")).href, "node:fs"]
		]);

		// As backlog's repo.ts makes a repository, runs a test in it and removes it however the test ends: a finally runs as
		// its block is left, by a return or a throw, and a catch takes what's thrown, from a call or the host.
		logged.length = 0;
		assert.deepEqual((await run(await program("try.ts", [
			"const removed: string[] = [];",
			"",
			"function parsed(text: string) {",
			"\ttry {",
			"\t\treturn JSON.parse(text);",
			"\t} catch (error) {",
			"\t\treturn (error as Error).name;",
			"\t} finally {",
			"\t\tremoved.push(text);",
			"\t}",
			"}",
			"",
			"async function withRepo(test: () => Promise<void>) {",
			"\ttry {",
			"\t\tawait test();",
			"\t} finally {",
			"\t\tremoved.push(\"repo\");",
			"\t}",
			"}",
			"",
			"console.log(parsed(\"[1]\"), parsed(\"{\"), [...removed]);",
			"",
			"try {",
			"\tawait withRepo(async () => {",
			"\t\tthrow new Error(\"Unable to find table.\");",
			"\t});",
			"} catch ({ message }) {",
			"\tconsole.log(message, [...removed]);",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				[1],
				"SyntaxError",
				["[1]", "{"]
			],
			[
				"Unable to find table.",
				["[1]", "{", "repo"]
			]
		]);

		// As backlog's load opens a span with `using`: what's declared is disposed of as its block is left, by running out,
		// a return or a throw, the last declared first.
		logged.length = 0;
		assert.deepEqual((await run(await program("using.ts", [
			"function span(name: string) {",
			"\treturn { [Symbol.dispose]: () => console.log(\"ended\", name) };",
			"}",
			"",
			"function load(fails: boolean) {",
			"\tusing loading = span(\"backlog.load.load\");",
			"\tusing files = span(\"backlog.git.files\");",
			"",
			"\tif (fails) {",
			"\t\tthrow new Error(\"Unable to read the records.\");",
			"\t}",
			"",
			"\treturn \"model\";",
			"}",
			"",
			"console.log(load(false));",
			"",
			"try {",
			"\tload(true);",
			"} catch ({ message }) {",
			"\tconsole.log(message);",
			"}",
			"",
			"{",
			"\tusing block = span(\"block\");",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["ended", "backlog.git.files"],
			["ended", "backlog.load.load"],
			["model"],
			["ended", "backlog.git.files"],
			["ended", "backlog.load.load"],
			["Unable to read the records."],
			["ended", "block"]
		]);

		// As silo's matched walks fs.glob: `for await` takes each value an async iterable gives, and each of a sync one's,
		// awaited.
		logged.length = 0;
		assert.deepEqual((await run(await program("glob.ts", [
			"const files: string[] = [];",
			"",
			"for await (const file of glob(\"src/*.ts\")) {",
			"\tfiles.push(file);",
			"}",
			"",
			"for await (const file of [Promise.resolve(\"cli/index.ts\")]) {",
			"\tfiles.push(file);",
			"}",
			"",
			"console.log(files);"
		]), {
			"globals": {
				"console": console,
				"glob": async function *(pattern: string) {
					for (const name of ["check", "test"]) {
						yield await Promise.resolve(pattern.replace("*", name));
					}
				}
			}
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["src/check.ts", "src/test.ts", "cli/index.ts"]
			]
		]);

		// As the debugger shows a stopped program's variables and steps it: as a statement starts, the host sees each name the
		// program can see there, by scope, innermost first, the module's last, an import's as what it's bound to, the calls
		// that led there, and what each caller sees.
		await program("limits.ts", ["export const limit = 2;"]);

		const seen: unknown[] = [];
		const calls: unknown[] = [];

		assert.deepEqual((await run(await program("tally.ts", [
			"import { limit } from \"./limits\";",
			"",
			"function tally(count: number) {",
			"\tconst doubled = count * limit;",
			"",
			"\treturn doubled;",
			"}",
			"",
			"tally(3);"
		]), {
			"statement": function(file, line, here) {
				if (file === at("tally.ts") && line === 5) {
					calls.push(here.calls());
					seen.push(...[
						here.visible(),
						here.visible(1)
					].map((visible) => visible.map((scope) => scope.map(([name, value]) => [
						name,
						typeof value === "function"
							? "function"
							: value
					]))));
				}

				return undefined;
			}
		})).error, undefined);
		assert.deepEqual(seen, [
			[
				[
					["count", 3],
					["doubled", 6]
				],
				[
					["tally", "function"],
					["limit", 2]
				]
			],
			[
				[
					["tally", "function"],
					["limit", 2]
				]
			]
		]);
		assert.deepEqual(calls, [
			[
				{
					"name": "tally",
					"file": at("tally.ts"),
					"line": 5
				},
				{
					"file": at("tally.ts"),
					"line": 8
				}
			]
		]);

		// A function that's one expression, as the debugger steps into it: its own call, with what it was given, and stepped
		// back to, it starts again. Coverage counts it as part of the statement it's in.
		{
			const entered: unknown[] = [];
			const doubled: unknown[] = [];
			let forked;
			const ended = await run(await program("concise.ts", [
				"const double = (count: number) =>",
				"\tcount * 2;",
				"const twice = async (count: number) => report(double(count));",
				"await twice(4);"
			]), {
				"globals": {
					"report": (value: unknown) => doubled.push(value)
				},
				"entering": function(_file, line, here) {
					entered.push([
						line,
						here.calls().map((call) => call.line),
						here.visible()[0]
					]);

					if (entered.length === 1) {
						forked = here.fork();
					}

					return entered.length === 2
						? forked
						: undefined;
				}
			});

			assert.equal(ended.error, undefined);
			assert.deepEqual(entered, [
				[
					2,
					[2, 3],
					[
						["count", 4]
					]
				],
				[
					1,
					[1, 2, 3],
					[
						["count", 4]
					]
				],
				[
					2,
					[2, 3],
					[
						["count", 4]
					]
				],
				[
					1,
					[1, 2, 3],
					[
						["count", 4]
					]
				]
			]);
			assert.deepEqual(doubled, [8]);
			assert.deepEqual(ended.ran[at("concise.ts")], [0, 2, 3]);
		}

		// As the debugger steps back (D-8): a fork taken as a statement starts puts the program back as it was there, and the
		// statement runs once from there. (forked at a line's second stop, and back there at its third)
		async function backAgain(name: string, lines: string[], stopAt: number) {
			const reported: unknown[][] = [];
			let stops = 0;
			let forked;
			const { error } = await run(await program(name, lines), {
				"globals": {
					"report": function(seen: unknown[]) {
						reported.push([...seen]);
					}
				},
				"statement": function(file, line, here) {
					if (file !== at(name) || line !== stopAt) {
						return undefined;
					}

					stops += 1;

					if (stops === 2) {
						forked = here.fork();
					}

					return stops === 3
						? forked
						: undefined;
				}
			});

			return {
				"error": error,
				"reported": reported
			};
		}

		// Inside a for…of over an array too, which takes the same values again.
		assert.deepEqual(await backAgain("again.ts", [
			"const seen: number[] = [];",
			"for (const each of [1, 2, 3]) {",
			"\tseen.push(each);",
			"}",
			"report(seen);"
		], 2), {
			"error": undefined,
			"reported": [
				[1, 2, 3]
			]
		});

		// And over a string, by code point, or a generator of the program's, which is put back where it had yielded.
		const iterated = [
			"function* letters() {",
			"\tyield \"a\";",
			"\tyield \"b\";",
			"\tyield \"c\";",
			"}",
			"const seen: string[] = [];",
			"for (const each of \"x🙂z\") {",
			"\tseen.push(each);",
			"}",
			"for (const each of letters()) {",
			"\tseen.push(each);",
			"}",
			"report(seen);"
		];

		for (const stopAt of [
			7,
			10
		]) {
			assert.deepEqual(await backAgain("iterated.ts", iterated, stopAt), {
				"error": undefined,
				"reported": [
					["x", "🙂", "z", "a", "b", "c"]
				]
			});
		}

		// And inside a generator's body, whether a for…of or the program's own next() runs it.
		assert.deepEqual(await backAgain("yields.ts", [
			"function* count() {",
			"\tfor (let id = 1; id <= 3; id += 1) {",
			"\t\tyield id;",
			"\t}",
			"}",
			"const seen: number[] = [];",
			"for (const each of count()) {",
			"\tseen.push(each);",
			"}",
			"report(seen);"
		], 2), {
			"error": undefined,
			"reported": [
				[1, 2, 3]
			]
		});
		assert.deepEqual(await backAgain("nexts.ts", [
			"function* count() {",
			"\tfor (let id = 1; id <= 3; id += 1) {",
			"\t\tyield id;",
			"\t}",
			"}",
			"const ids = count();",
			"report([ids.next().value, ids.next().value, ids.next().value, ids.next().done]);"
		], 2), {
			"error": undefined,
			"reported": [
				[1, 2, 3, true]
			]
		});

		// What the host made isn't the program's, though the program holds it: a step back leaves the host's class as the host
		// left it, as tsval stepping its own steps back needs, TypeScript's node classes being the host's to both.
		{
			class Made {}

			let changed = false;
			const reported: unknown[][] = [];
			let stops = 0;
			let forked;
			const { error } = await run(await program("made.ts", [
				"const made = make();",
				"for (const each of [1, 2, 3]) {",
				"\tnote(each);",
				"}",
				"report([\"later\" in made]);"
			]), {
				"globals": {
					"make": () => new Made(),
					// (once: the host doesn't change its class again as the step back calls it again)
					"note": function(each: number) {
						if (each === 2 && !changed) {
							changed = true;
							Object.defineProperty(Made.prototype, "later", { "configurable": true, "value": true });
						}
					},
					"report": function(seen: unknown[]) {
						reported.push(seen);
					}
				},
				"statement": function(file, line, here) {
					if (file !== at("made.ts") || line !== 2) {
						return undefined;
					}

					stops += 1;

					if (stops === 2) {
						forked = here.fork();
					}

					return stops === 3
						? forked
						: undefined;
				}
			});

			assert.deepEqual({ "error": error, "reported": reported }, {
				"error": undefined,
				"reported": [
					[true]
				]
			});
		}

		// Across awaits too: a fork holds each task waiting, each promise unsettled and each generator, so a step back to a
		// stop in another task, or in an async call that hasn't awaited yet, puts them all back.
		async function steppedBack(forkAt: number, backAt: number) {
			const seen: number[][] = [];
			const stopped: number[] = [];
			let fork;

			const { error } = await run(await program("waits.ts", [
				"function* count() {",
				"\tlet id = 0;",
				"\twhile (true) {",
				"\t\tid += 1;",
				"\t\tyield id;",
				"\t}",
				"}",
				"async function tick(n: number) {",
				"\tawait null;",
				"\treturn n * 2;",
				"}",
				"const ids = count();",
				"async function main() {",
				"\tconst seen: number[] = [];",
				"\tfor (const each of [1, 2, 3]) {",
				"\t\tseen.push(await tick(each) + ids.next().value);",
				"\t}",
				"\treport(seen);",
				"}",
				"await main();"
			]), {
				"globals": {
					"report": function(values: number[]) {
						seen.push([...values]);
					}
				},
				"statement": function(file, line, here) {
					if (file !== at("waits.ts") || (line !== 9 && line !== 15)) {
						return undefined;
					}

					stopped.push(line);

					if (stopped.length - 1 === forkAt) {
						fork = here.fork();
					}

					return stopped.length - 1 === backAt
						? fork
						: undefined;
				}
			});

			return {
				"error": error,
				"seen": seen,
				"stopped": stopped.join(" ")
			};
		}

		// (back from main's last turn to tick's first, after its await, and from tick's last to main's first, before it
		// awaited anything)
		assert.deepEqual(await steppedBack(1, 4), {
			"error": undefined,
			"seen": [
				[3, 6, 9]
			],
			"stopped": "15 9 15 9 15 9 15 9 15 9"
		});
		assert.deepEqual(await steppedBack(0, 5), {
			"error": undefined,
			"seen": [
				[3, 6, 9]
			],
			"stopped": "15 9 15 9 15 9 15 9 15 9 15 9"
		});

		// And with a timer set: a fork keeps it, and a step back sets it again, due when it was, on the clock as it was.
		// (what the host's report was told before the step back stays told)
		const slept: unknown[][] = [];
		let reports = 0;
		let timedFork;

		assert.equal((await run(await program("sleeps.ts", [
			"function sleep(ms: number) {",
			"\treturn new Promise((resolve) => setTimeout(resolve, ms));",
			"}",
			"setTimeout(() => report(\"late\", Date.now()), 200);",
			"for (const each of [1, 2, 3]) {",
			"\tawait sleep(1);",
			"\treport(each, Date.now());",
			"}"
		]), {
			"now": 0,
			"globals": {
				"setTimeout": setTimeout,
				"report": function(...values: unknown[]) {
					slept.push(values);
				}
			},
			"statement": function(file, line, here) {
				if (file !== at("sleeps.ts") || line !== 6) {
					return undefined;
				}

				reports += 1;

				if (reports === 1) {
					timedFork = here.fork();
				}

				return reports === 3
					? timedFork
					: undefined;
			}
		})).error, undefined);
		assert.deepEqual(slept, [
			[1, 1],
			[2, 2],
			[1, 1],
			[2, 2],
			[3, 3],
			["late", 200]
		]);

		// And while it awaits a promise the host made, as a package's: what the host settled it to since the fork, it's
		// settled to again after the step back, as the host won't settle it twice.
		const gate = Promise.withResolvers<string>();
		const opened: unknown[][] = [];
		let gateStops = 0;
		let gateFork;

		assert.equal((await run(await program("gate.ts", [
			"gate.then((value) => report(\"gate\", value));",
			"async function main() {",
			"\tfor (const each of [1, 2, 3]) {",
			"\t\tawait null;",
			"\t\treport(each);",
			"\t}",
			"}",
			"await main();"
		]), {
			"globals": {
				"gate": gate.promise,
				"report": function(...values: unknown[]) {
					opened.push(values);
				}
			},
			"statement": function(file, line, here) {
				if (file !== at("gate.ts") || line !== 4) {
					return undefined;
				}

				gateStops += 1;

				if (gateStops === 1) {
					gateFork = here.fork();
				} else if (gateStops === 2) {
					gate.resolve("open");
				}

				return gateStops === 3
					? gateFork
					: undefined;
			}
		})).error, undefined);
		assert.deepEqual(opened, [
			[1],
			[2],
			[1],
			["gate", "open"],
			[2],
			[3]
		]);

		// A stub's throw isn't the program's to catch: it ends the run, where it's seen.
		assert.equal(((await run(await program("stub.ts", [
			"try {",
			"\twith (Math) { PI; }",
			"} catch {",
			"\tconsole.log(\"caught\");",
			"}"
		]), {
			"globals": { "console": console }
		})).error as Error).message, "WithStatement is not yet implemented.");

		// What Node would do differently throws as Node does, or says it's not built: it never runs on with a wrong value.
		const wrongs = {
			"constant.ts": {
				"lines": [
					"const limit = 1;",
					"limit = 2;"
				],
				"message": "Assignment to constant variable."
			},
			"shadowed.ts": {
				"lines": [
					"const limit = 1;",
					"{",
					"\tconsole.log(limit);",
					"\tconst limit = 2;",
					"}"
				],
				"message": "Cannot access 'limit' before initialization"
			}
		};

		for (const [name, { lines, message }] of Object.entries(wrongs)) {
			assert.equal(((await run(await program(name, lines), {
				"globals": { "console": console }
			})).error as Error)?.message, message, name);
		}

		// A generator of the program's runs from its first `next` to a yield, and on from there at the next, with what that
		// sends; a return from it runs its finally first, as a spread doesn't need and a `break` does. An async one awaits
		// what it yields, and a `for await` takes each.
		logged.length = 0;
		assert.deepEqual((await run(await program("generated.ts", [
			"function* count(limit: number) {",
			"\ttry {",
			"\t\tfor (let each = 1; each <= limit; each += 1) {",
			"\t\t\tconst sent = yield each;",
			"",
			"\t\t\tif (sent !== undefined) {",
			"\t\t\t\tconsole.log(\"sent\", sent);",
			"\t\t\t}",
			"\t\t}",
			"\t} finally {",
			"\t\tconsole.log(\"closed\");",
			"\t}",
			"",
			"\treturn \"done\";",
			"}",
			"",
			"console.log([...count(2)]);",
			"const counting = count(3);",
			"console.log(counting.next(), counting.next(\"hi\"), counting.return(9), counting.next());",
			"",
			"for (const each of count(5)) {",
			"\tif (each === 2) {",
			"\t\tbreak;",
			"\t}",
			"}",
			"",
			"async function* later() {",
			"\tyield Promise.resolve(1);",
			"\tyield 2;",
			"}",
			"",
			"const got: number[] = [];",
			"",
			"for await (const each of later()) {",
			"\tgot.push(each);",
			"}",
			"",
			"console.log(got);",
			"console.log(Object.getPrototypeOf(later).constructor.name, count(1) instanceof count);"
		]), {
			"globals": { "console": console, "Promise": Promise, "Object": Object }
		})).error, undefined);
		assert.deepEqual(logged, [
			["closed"],
			[
				[1, 2]
			],
			["sent", "hi"],
			["closed"],
			[
				{ "value": 1, "done": false },
				{ "value": 2, "done": false },
				{ "value": 9, "done": true },
				{ "value": undefined, "done": true }
			],
			["closed"],
			[
				[1, 2]
			],
			["AsyncGeneratorFunction", true]
		]);

		// As Node's: a generator's parameters are bound at its call, defaults and all, before its body's first `next`; an
		// async one awaits what it returns; and a `for await` left early closes what it iterates.
		logged.length = 0;
		assert.deepEqual((await run(await program("generators-as-node.ts", [
			"const order: string[] = [];",
			"",
			"function* numbered(start = (order.push(\"default\"), 1)) {",
			"\torder.push(\"body\");",
			"\tyield start;",
			"}",
			"",
			"const numbering = numbered();",
			"",
			"order.push(\"called\");",
			"numbering.next();",
			"console.log(order);",
			"",
			"async function* settles() {",
			"\treturn Promise.resolve(\"returned\");",
			"}",
			"",
			"console.log(await settles().next());",
			"",
			"async function* endless() {",
			"\ttry {",
			"\t\tyield 1;",
			"\t\tyield 2;",
			"\t} finally {",
			"\t\tconsole.log(\"closed\");",
			"\t}",
			"}",
			"",
			"for await (const each of endless()) {",
			"\tif (each === 1) {",
			"\t\tbreak;",
			"\t}",
			"}"
		]), {
			"globals": { "console": console, "Promise": Promise }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["default", "called", "body"]
			],
			[
				{ "value": "returned", "done": true }
			],
			["closed"]
		]);

		// As bablr-language-ts's grammar delegates with `yield* before[refName]()`: a generator gives each value of what it
		// delegates to as its own, passes what it's resumed with on to it, a throw that it catches too, and has its return
		// value as the expression's.
		logged.length = 0;
		assert.deepEqual((await run(await program("delegated.ts", [
			"function* inner() {",
			"\tconst told = yield \"asked\";",
			"",
			"\ttry {",
			"\t\tyield told;",
			"\t} catch (error) {",
			"\t\tyield \"caught \" + error;",
			"\t}",
			"",
			"\treturn \"inner's\";",
			"}",
			"",
			"function* outer() {",
			"\tyield* [1, 2];",
			"\tyield \"ended \" + (yield* inner());",
			"}",
			"",
			"const delegating = outer();",
			"",
			"console.log(delegating.next().value, delegating.next().value, delegating.next().value, delegating.next(\"told\").value, delegating.throw(\"thrown\").value, delegating.next().value, delegating.next().done);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				1,
				2,
				"asked",
				"told",
				"caught thrown",
				"ended inner's",
				true
			]
		]);

		// A return or a throw out of a `for await` waits for what its iterator's `return()` gives too, before it goes on.
		logged.length = 0;
		assert.deepEqual((await run(await program("closes-as-node.ts", [
			"async function* closes() {",
			"\ttry {",
			"\t\tyield 1;",
			"\t} finally {",
			"\t\tawait null;",
			"\t\tawait null;",
			"\t\tconsole.log(\"closed\");",
			"\t}",
			"}",
			"",
			"async function first() {",
			"\tfor await (const each of closes()) {",
			"\t\treturn each;",
			"\t}",
			"}",
			"",
			"console.log(await first());",
			"",
			"async function fails() {",
			"\tfor await (const each of closes()) {",
			"\t\tthrow new Error(\"failed at \" + each);",
			"\t}",
			"}",
			"",
			"try {",
			"\tawait fails();",
			"} catch (error) {",
			"\tconsole.log((error as Error).message);",
			"}"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			["closed"],
			[1],
			["closed"],
			["failed at 1"]
		]);

		// An iterator left before it's done is closed, as a generator of the host's is by a return from a for…of over it, or
		// by a pattern that takes only its first value.
		logged.length = 0;
		await run(await program("closed.ts", [
			"function first() {",
			"\tfor (const each of numbers()) {",
			"\t\treturn each;",
			"\t}",
			"}",
			"",
			"console.log(first());",
			"const [one] = numbers();",
			"console.log(one);"
		]), {
			"globals": {
				"console": console,
				"numbers": function *() {
					try {
						yield 1;
						yield 2;
					} finally {
						console.log("closed");
					}
				}
			}
		});
		assert.deepEqual(logged, [
			["closed"],
			[1],
			["closed"],
			[1]
		]);

		// A method called through brackets, parentheses or a cast still has its object as its `this`. `f?.()` is undefined
		// at a nullish `f`, but parentheses end a chain, so `(none?.who)()` calls undefined.
		logged.length = 0;
		const host = {
			"who": function() {
				return this === host;
			}
		};
		const receivers = await run(await program("receivers.ts", [
			"const key = \"who\";",
			"const none = undefined;",
			"",
			"console.log(host[key](), (host.who)(), (host.who as () => boolean)(), host?.[key]?.(), none?.());",
			"(none?.who)();"
		]), {
			"globals": { "console": console, "host": host }
		});

		assert.deepEqual(logged, [
			[true, true, true, true, undefined]
		]);
		assert.match((receivers.error as TypeError).message, /is not a function$/u);

		// A `declare` names what's there already, as a global, and runs nothing.
		logged.length = 0;
		const ambient = await program("ambient.ts", ["declare const FLAG: string;", "console.log(FLAG);"]);

		assert.deepEqual(outcome(await run(ambient, {
			"globals": { "console": console, "FLAG": "on" }
		})), {
			"ran": {
				[ambient]: [1]
			}
		});
		assert.deepEqual(logged, [
			["on"]
		]);

		// As workbench/git/git-history.ts imports git-engine.ts whole: the namespace holds what it exports, and nothing else.
		logged.length = 0;
		await program("engine.ts", [
			"export const log = (): number => 2;",
			"export function head(): string { return \"main\"; }",
			"const hidden = 1;",
			"export interface Commit { \"sha\": string }"
		]);
		assert.deepEqual((await run(await program("history.ts", [
			"import * as engine from \"./engine\";",
			"",
			"console.log(Object.keys(engine), engine.log(), engine.head(), engine[Symbol.toStringTag]);"
		]), {
			"globals": { "console": console }
		})).error, undefined);
		assert.deepEqual(logged, [
			[
				["head", "log"],
				2,
				"main",
				"Module"
			]
		]);

		// The program's functions are functions: the language's built-ins call them back, and a package could.
		logged.length = 0;
		assert.deepEqual(outcome(await run(await program("callbacks.ts", [
			"function keep(name: string): boolean {",
			"\treturn name !== \"hidden\";",
			"}",
			"",
			"console.log([1, 2].map((n) => n + 1), [\"shown\", \"hidden\"].filter(keep), typeof keep, keep.name, keep.length);"
		]), {
			"globals": { "console": console }
		})), {
			"ran": {
				[at("callbacks.ts")]: [1, 4]
			}
		});
		assert.deepEqual(logged, [
			[
				[2, 3],
				["shown"],
				"function",
				"keep",
				1
			]
		]);

		// A file and what it imports, as shell/github-auth.ts imports shell/address.ts: the imported file runs first, its
		// arrow is called at load, and each file's lines are its own.
		logged.length = 0;
		await program("address.ts", [
			"export const PRODUCTION = { \"site\": \"https://editor.unusuallygood.dev\", \"app\": \"unusually-good-editor\" };",
			"",
			"export const isProduction = (): boolean => globalThis.location?.origin === PRODUCTION.site;"
		]);
		assert.deepEqual((await run(await program("github-auth.ts", [
			"import { isProduction, PRODUCTION } from \"./address\";",
			"",
			"export type AuthProvider = typeof fetch;",
			"",
			`console.log(\`https://github.com/apps/\${isProduction() ? PRODUCTION.app : "unusually-good-editor-dev"}/installations/new\`);`
		]), {
			"globals": { "console": console }
		})).ran, {
			[at("address.ts")]: [0, 2],
			[at("github-auth.ts")]: [4]
		});
		assert.deepEqual(logged, [
			["https://github.com/apps/unusually-good-editor-dev/installations/new"]
		]);

		// As backlog's load.ts reads the latest reach: a nullish link ends the whole chain, its method calls too.
		logged.length = 0;
		await run(await program("latest.ts", [
			"const latest = new Map([[\"F-12\", { \"reacher\": { \"at\": \"2026-12-05\" } }]]);",
			"const line = { \"by\": undefined as string[] | undefined };",
			"",
			"console.log(latest.get(\"F-12\")?.reacher.at ?? \"\", latest.get(\"F-13\")?.reacher.at ?? \"\", line.by?.includes(\"F-12\") === true, latest.get(\"F-13\")?.reacher.at.slice(0, 4));"
		]), {
			"globals": { "console": console }
		});
		assert.deepEqual(logged, [
			["2026-12-05", "", false, undefined]
		]);

		// As `node --import ./setup.ts main.ts` runs a setup file first: the two share the modules they import.
		logged.length = 0;
		await program("shared.ts", ["export const seen: string[] = [];"]);
		await run(await program("main.ts", ["import { seen } from \"./shared\";", "", "console.log(seen);"]), {
			"globals": { "console": console },
			"imports": [await program("setup.ts", ["import { seen } from \"./shared\";", "", "seen.push(\"setup\");"])]
		});
		assert.deepEqual(logged, [
			[
				["setup"]
			]
		]);

		// As a program reading stdin runs on while it's read: what it does with what's typed is part of the run.
		logged.length = 0;
		let typed: (text: string) => void;
		const echo = await program("echo.ts", ["onTyped(function(text: string) {", "\tconsole.log(\"got\", text);", "});"]);

		assert.deepEqual((await run(echo, {
			"globals": {
				"console": console,
				"onTyped": function(listener: (text: string) => void) {
					typed = listener;
				}
			},
			"lasts": async function() {
				await new Promise(function(resolve) {
					setTimeout(resolve, 0);
				});
				typed("one");
			}
		})).ran, {
			[echo]: [0, 1]
		});
		assert.deepEqual(logged, [
			["got", "one"]
		]);

		// As the host's node:test runs a program's tests, each on a timer of one or the other: the run lasts until neither
		// waits on anything.
		logged.length = 0;
		let hostWaits: Promise<void> | undefined;

		await run(await program("turns.ts", [
			"setTimeout(() => later(() => setTimeout(() => later(() => console.log(\"last\")), 5)), 5);"
		]), {
			"globals": {
				"console": console,
				"setTimeout": setTimeout,
				"later": function(callback: () => void) {
					hostWaits = new Promise(function(resolve) {
						setTimeout(function() {
							callback();
							resolve();
						}, 5);
					});
				}
			},
			"lasts": () => hostWaits
		});
		assert.deepEqual(logged, [
			["last"]
		]);

		// As a test waits on a timer: the run lasts until it fires, the clock reads when it was due, and one cleared never
		// fires.
		logged.length = 0;
		const timed = await program("timed.ts", [
			"const start = Date.now();",
			"const never = setTimeout(function() {",
			"\tconsole.log(\"never\");",
			"}, 10);",
			"",
			"clearTimeout(never);",
			"setTimeout(function(word: string) {",
			"\tconsole.log(word, Date.now() - start);",
			"}, 20, \"fired\");"
		]);

		assert.deepEqual((await run(timed, {
			"globals": {
				"console": console,
				"setTimeout": setTimeout,
				"clearTimeout": clearTimeout
			}
		})).ran, {
			[timed]: [0, 1, 5, 6, 7]
		});
		assert.deepEqual(logged, [
			["fired", 20]
		]);

		// As @playwright/test clears a test's timeout, none set, while the test is a job still to run: the run lasts on the
		// timer that job sets.
		logged.length = 0;
		await run(await program("cleared.ts", [
			"setTimeout(function() {",
			"\tclearTimeout(undefined);",
			"\tPromise.resolve().then(() => undefined).then(function() {",
			"\t\tsetTimeout(() => console.log(\"set by a job\"), 10);",
			"\t});",
			"}, 0);"
		]), {
			"globals": {
				"console": console,
				"setTimeout": setTimeout,
				"clearTimeout": clearTimeout
			}
		});
		assert.deepEqual(logged, [
			["set by a job"]
		]);

		// As almostnode's runtime.ts sets a minute's timer and unrefs it: setTimeout gives Node's Timeout, and the run
		// doesn't last on one unref'd, which never fires, as Node's process doesn't. One ref'd again does.
		logged.length = 0;
		const unrefed = Date.now();

		await run(await program("unrefed.ts", [
			"setTimeout(() => console.log(\"minute\"), 60_000).unref();",
			"const held = setTimeout(() => console.log(\"held\"), 20);",
			"held.unref();",
			"held.ref();",
			"console.log(\"holds\", held.hasRef());",
			"clearTimeout(setTimeout(() => console.log(\"cleared\"), 10));"
		]), {
			"globals": {
				"console": console,
				"setTimeout": setTimeout,
				"clearTimeout": clearTimeout
			}
		});
		assert.deepEqual(logged, [
			["holds", true],
			["held"]
		]);
		assert.ok(Date.now() - unrefed < 10_000);

		// As hub's model.ts waits for a delivery to settle: setImmediate waits for the host's next turn, after the program's jobs.
		logged.length = 0;
		await run(await program("settle.ts", [
			"const order: string[] = [];",
			"setImmediate(function(word: string) {",
			"\torder.push(word);",
			"\tconsole.log(order);",
			"}, \"immediate\");",
			"Promise.resolve().then(() => { order.push(\"job\"); });"
		]), {
			"globals": { "console": console, ...timers }
		});
		assert.deepEqual(logged, [
			[
				["job", "immediate"]
			]
		]);

		// Skip Waits (F-47): a run whose waits are skipped fires each timer as soon as nothing else is left to do, in the
		// order they're due on its clock, without waiting the time out. An interval does too, until it's cleared.
		logged.length = 0;
		const skipStart = performance.now();

		assert.equal((await run(await program("skips.ts", [
			"setTimeout(() => console.log(\"minute\", Date.now()), 60_000);",
			"setTimeout(() => console.log(\"second\", Date.now()), 1_000);",
			"setTimeout(() => console.log(\"hour\", Date.now()), 3_600_000);",
			"let ticks = 0;",
			"const ticking = setInterval(function() {",
			"\tticks += 1;",
			"\tconsole.log(\"tick\", Date.now());",
			"\tif (ticks === 2) { clearInterval(ticking); }",
			"}, 40_000);",
			"Promise.resolve().then(() => console.log(\"job\", Date.now()));"
		]), {
			"now": 0,
			"globals": { "console": console, ...timers },
			"skipping": function(skip) {
				skip(true);
			}
		})).error, undefined);
		assert.deepEqual(logged, [
			["job", 0],
			["second", 1000],
			["tick", 40_000],
			["minute", 60_000],
			["tick", 80_000],
			["hour", 3_600_000]
		]);
		assert.ok(performance.now() - skipStart < 5000);

		// A program goes without some of its statements, wherever they would run, as if they weren't written: a loop's body too.
		logged.length = 0;
		const without = await run(await program("without.ts", [
			"let total = 0;",
			"for (const each of [1, 2, 3]) {",
			"\ttotal += each; console.log(each);",
			"}",
			"console.log(total);"
		]), {
			"globals": { "console": console },
			"without": [
				{
					"file": at("without.ts"),
					"line": 2,
					"character": 1
				},
				{
					"file": at("without.ts"),
					"line": 4,
					"character": 0
				}
			]
		});

		assert.equal(without.error, undefined);
		assert.deepEqual(logged, [
			[1],
			[2],
			[3]
		]);

		// Stopped, the host sees the run's timers still to fire, as the debugger's Variables view lists them (F-47): each by
		// how it was set, its delay, how long until it's due on the run's clock, and its callback.
		const waits: unknown[] = [];

		assert.equal((await run(await program("waits-listed.ts", [
			"function later() {}",
			"const minute = setTimeout(later, 60_000);",
			"const ticking = setInterval(() => undefined, 1_000);",
			"clearInterval(ticking);",
			"const every = setInterval(later, 500);",
			"const listed = true;",
			"clearTimeout(minute);",
			"clearInterval(every);"
		]), {
			"now": 0,
			"globals": timers,
			"statement": function(file, line, here) {
				if (file === at("waits-listed.ts") && line === 5) {
					waits.push(...here.waits().map(({ callback, ...each }) => ({ ...each, "callback": callback.name })));
				}

				return undefined;
			}
		})).error, undefined);
		assert.deepEqual(waits, [
			{
				"kind": "setTimeout",
				"delay": 60_000,
				"in": 60_000,
				"callback": "later"
			},
			{
				"kind": "setInterval",
				"delay": 500,
				"in": 500,
				"callback": "later"
			}
		]);

		// As observability's metrics.ts samples on an interval until it's disposed: it fires a delay apart on the clock, and
		// the run lasts until it's cleared.
		logged.length = 0;
		await run(await program("every.ts", [
			"const start = Date.now();",
			"let fired = 0;",
			"const every = setInterval(function() {",
			"\tfired += 1;",
			"\tconsole.log(fired, Date.now() - start);",
			"\tif (fired === 3) { clearInterval(every); }",
			"}, 10);"
		]), {
			"globals": { "console": console, ...timers }
		});
		assert.deepEqual(logged, [
			[1, 10],
			[2, 20],
			[3, 30]
		]);

		// As Run File's process.exit ends a program: the host's Halt is taken by no catch or finally, in an async call or by
		// a promise's catch, and no timer or job of the program's runs after it: `main` resumes before the job queued after
		// it, as in Node.
		const { Halt } = await import("./bindings");

		logged.length = 0;
		const halted = await run(await program("halted.ts", [
			"setTimeout(() => console.log(\"timer\"), 0);",
			"",
			"async function main() {",
			"\tawait null;",
			"",
			"\ttry {",
			"\t\texit(3);",
			"\t} catch {",
			"\t\tconsole.log(\"caught\");",
			"\t} finally {",
			"\t\tconsole.log(\"finally\");",
			"\t}",
			"}",
			"",
			"main().catch(() => console.log(\"rejected\"));",
			"Promise.resolve().then(() => console.log(\"job\"));",
			"console.log(\"started\");"
		]), {
			"globals": {
				"console": console,
				...timers,
				"exit": function(code: number) {
					throw new Halt(`Process exited with code ${code}`);
				}
			}
		});

		assert.equal((halted.error as Error).message, "Process exited with code 3");
		assert.deepEqual(logged, [
			["started"]
		]);

		// A rejection nothing handles reaches the host, as Node's does, which ends the program with it: a module's inline tests
		// run in an async function nothing waits for fail when one does (F-125). One that's handled doesn't, however late in
		// the same turn.
		logged.length = 0;

		let crash: (error: unknown) => void;

		function unhandled(reason: unknown) {
			crash(reason);
		}

		process.on("unhandledRejection", unhandled);

		const crashed = await run(await program("unwaited.ts", [
			"const handled = Promise.reject(new Error(\"handled\"));",
			"",
			"Promise.resolve().then(() => handled.catch((error) => console.log(error.message)));",
			"setTimeout(() => console.log(\"timer\"), 50);",
			"void (async function() {",
			"\tawait handled.catch(() => undefined);",
			"\tthrow new Error(\"Nothing waits.\");",
			"})();"
		]), {
			"globals": { "console": console, ...timers },
			"crashing": function(crashes) {
				crash = crashes;
			}
		});

		process.off("unhandledRejection", unhandled);
		assert.equal((crashed.error as Error).message, "Nothing waits.");
		assert.deepEqual(logged, [
			["handled"]
		]);

		// Stopped, an expression is worth what it would be in the call asked about, sets what it assigns, and calls what
		// it calls, which stops nowhere and isn't counted as the program's: a value it shows is one the program could have.
		logged.length = 0;

		const answers: unknown[] = [];
		const evaluated = await run(await program("evaluate.ts", [
			"function double(count: number) {",
			"\treturn count * 2;",
			"}",
			"",
			"function tally(this: unknown, count: number) {",
			"\tlet total = 1;",
			"\tconsole.log(total);",
			"\treturn total;",
			"}",
			"",
			"const count = 40;",
			"console.log(tally(3));"
		]), {
			"globals": { "console": console },
			"statement": function(_file, line, here) {
				if (line === 6) {
					const refused = (text: string) => {
						try {
							return here.evaluate(text);
						} catch (error) {
							return `${(error as Error).name}: ${(error as Error).message}`;
						}
					};

					answers.push(here.evaluate("count + total"), here.evaluate("count + 2", 1), here.evaluate("[1, 2].map((each) => double(each))"), here.evaluate("{ count } as { count: number } // so"), here.evaluate("total = double(4)"), refused("missing"), refused("count +"), refused("double(null.length)"));
				}

				return undefined;
			}
		});

		assert.deepEqual(answers, [
			4,
			42,
			[2, 4],
			{ "count": 3 },
			8,
			"ReferenceError: missing is not defined",
			"SyntaxError: Expression expected.",
			"TypeError: Cannot read properties of null (reading 'length')"
		]);
		assert.deepEqual(logged, [
			[8],
			[8]
		]);
		assert.deepEqual(evaluated.ran, {
			[at("evaluate.ts")]: [5, 6, 7, 10, 11]
		});
		assert.equal(evaluated.observed[at("evaluate.ts")].purity.length, 1);

		// Each throw is told once, before what catches it does, with whether anything will: through native code that called
		// the program's function too.
		const thrown: unknown[] = [];
		const threw = await run(await program("throws.ts", [
			"try {",
			"\t[1].map((each) => { throw new Error(\"caught \" + each); });",
			"} catch {}",
			"",
			"const left = 2;",
			"[left].forEach((each) => { throw new Error(\"left \" + each); });"
		]), {
			"throwing": function({ error, caught }, here) {
				thrown.push([
					(error as Error).message,
					caught,
					here.calls()[0].line,
					here.evaluate("each + 1")
				]);
			}
		});

		assert.deepEqual(thrown, [
			["caught 1", true, 1, 2],
			["left 2", false, 5, 3]
		]);
		assert.equal((threw.error as Error).message, "left 2");

		// The language's own statements and expressions do what Node's do: each program says here what it says there.
		const programs: Record<string, string[]> = {
			"loose": [
				"console.log(null == undefined, 1 == \"1\", null != 0, [] == \"\", 2 ** 3);",
				"let power = 2;",
				"power **= 3;",
				"console.log(power);",
				";;",
				"if (power === 8);",
				"debugger;"
			],
			"bigints": [
				"let count = 5n;",
				"count++;",
				"count *= 2n;",
				"console.log(count--, count, -count, ~1n, 1_000n, 0xffn, 1n < 2, 2n == 2, typeof count);",
				"try { +count; } catch (error) { console.log(error.name); }"
			],
			"vars": [
				"console.log(typeof later, before());",
				"var later = 1;",
				"function before() { return later; }",
				"var each = [];",
				"for (var at = 0; at < 3; at++) { each.push(() => at); }",
				"console.log(each.map((get) => get()), at);",
				"{ var inner = 4; }",
				"console.log(inner);",
				"function given(value) { var value; console.log(value); var value = 2; return value; }",
				"console.log(given(1));"
			],
			"labels": [
				"const seen = [];",
				"outer: for (let one = 0; one < 3; one++) {",
				"\tfor (const two of [0, 1, 2]) {",
				"\t\ttry {",
				"\t\t\tif (two === 1) { continue outer; }",
				"\t\t\tif (one === 2) { break outer; }",
				"\t\t\tseen.push([one, two]);",
				"\t\t} finally { seen.push(\"left\"); }",
				"\t}",
				"}",
				"console.log(seen);",
				"only: { console.log(\"in\"); break only; }",
				"function broken() { for (;;) { try { return 1; } finally { break; } } return 2; }",
				"console.log(broken());",
				"let turns = 0;",
				"again: do { turns++; while (true) { if (turns < 3) { continue again; } break again; } } while (turns < 10);",
				"console.log(turns);"
			],
			"names": [
				"const up = Object.create({ \"inherited\": 1 });",
				"Object.assign(up, { \"one\": 1, \"two\": 2, \"three\": 3 });",
				"for (const name in up) { console.log(name); delete up.two; }",
				"for (var none in null) {}",
				"console.log(none);",
				"const at = {};",
				"for (at.each in [\"a\", \"b\"]);",
				"console.log(at.each);"
			],
			"given": [
				"const into = {};",
				"for (into.last of [1, 2]);",
				"let first, second, rest;",
				"for ([first, second = 9] of [[1], [2, 3]]) { console.log(first, second); }",
				"({ first, \"b\": into.b, \"c\": [second = 3], ...rest } = { \"first\": 1, \"b\": 2, \"c\": [], \"d\": 4 });",
				"console.log(first, into, second, rest);",
				"[first, second] = [second, first];",
				"const key = \"named\";",
				"({ [key]: into[key] = \"default\" } = {});",
				"const { [key + \"Too\"]: too = 1 } = { \"namedToo\": 7 };",
				"console.log(first, second, into, too);",
				"const endless = { [Symbol.iterator]: () => ({ \"next\": () => ({ \"value\": 1, \"done\": false }), \"return\": () => { console.log(\"closed\"); return {}; } }) };",
				"[first] = endless;"
			],
			"arguments": [
				"function count() { return [arguments.length, (() => arguments[1])(), ...arguments]; }",
				"console.log(count(1, 2, 3), Object.prototype.toString.call((function() { return arguments; })()));"
			],
			"constructed": [
				"function Counter(from) { this.from = from; }",
				"Counter.prototype.next = function() { return this.from += 1; };",
				"const counter = new Counter(3);",
				"console.log(counter.next(), counter instanceof Counter, counter.constructor === Counter);",
				"function Other() { return { \"other\": new.target === Other }; }",
				"console.log(new Other());",
				"try { new (() => 1)(); } catch (error) { console.log(error.name); }"
			],
			"classes": [
				"class Tally {",
				"\tstatic #made = 1;",
				"\t#value = 1;",
				"\tstatic get made() { return Tally.#made; }",
				"\tstatic set made(value) { Tally.#made = value; }",
				"\tstatic #more() { return ++Tally.#made; }",
				"\tstatic { this.first = this.#more(); }",
				"\tstatic last = this.first + 1;",
				"\tget #double() { return this.#value * 2; }",
				"\tset #double(value) { this.#value = value; }",
				"\ttwice() { this.#double = 4; this.#double += 1; return [this.#double, #value in this]; }",
				"\t[\"computed\" + 1]() {}",
				"}",
				"Tally.made = 5;",
				"console.log(Tally.made, Tally.first, Tally.last, new Tally().twice(), new Tally().computed1.name, Object.getOwnPropertyNames(Tally.prototype));",
				"class Loud extends Tally { set volume(value) { super.volume = value + 1; } twice() { return super.twice().length; } }",
				"const loud = new Loud();",
				"loud.volume = 1;",
				"console.log(loud.twice(), Object.keys(loud));"
			],
			"literals": [
				"const base = { hello() { return \"hello \" + this.name; } };",
				"const symbol = Symbol(\"key\");",
				"const made = { \"__proto__\": base, \"name\": \"made\", hello() { return super.hello() + \"!\"; }, get [\"loud\" + \"er\"]() { return super.hello().toUpperCase(); }, [symbol]() {} };",
				"console.log(made.hello(), made.louder, made[symbol].name);",
				"const __proto__ = 5;",
				"console.log(Object.keys({ __proto__ }), [1, , 3].length, 1 in [1, , 3]);"
			],
			"delegates": [
				"async function* inner() { try { yield 1; yield 2; return \"returned\"; } finally { console.log(\"left\"); } }",
				"async function* outer() { console.log(yield* inner()); yield* [Promise.resolve(5), 6]; }",
				"for await (const each of outer()) { console.log(each); }",
				"const stopped = outer();",
				"await stopped.next();",
				"console.log(await stopped.return(9), await stopped.next());"
			],
			"disposes": [
				"const disposable = (name) => ({ [Symbol.dispose]() { console.log(\"disposed\", name); } });",
				"for (using each of [disposable(1), disposable(2), disposable(3)]) { if (each === undefined) { continue; } console.log(\"turn\"); }"
			],
			"typed": [
				"enum Level { Low, High = 5, Higher, Name = \"name\", Both = Low | High }",
				"console.log(Level, Level[5]);",
				"class Named { public constructor(private readonly name: string, public count = 2) { console.log(this.name); } }",
				"class Longer extends Named { public length = this.count; public constructor(public extra: number) { super(\"longer\"); } }",
				"console.log(JSON.stringify(new Longer(3)));"
			],
			"forever": [
				"function down(depth) { return down(depth + 1) + 1; }",
				"try { down(0); } catch (error) { console.log(error.name, error.message); }"
			]
		};

		for (const [name, lines] of Object.entries(programs)) {
			const said: unknown[][] = [];
			const spoken = {
				"log": (...values: unknown[]) => said.push(values)
			};
			const native = ts.transpileModule(lines.join("\n"), {
				"compilerOptions": { "target": ts.ScriptTarget.ESNext, "module": ts.ModuleKind.ESNext }
			}).outputText;

			logged.length = 0;

			const { "error": failed } = await run(await program(`${name}.ts`, lines), {
				"globals": { "console": console }
			});

			assert.equal(failed, undefined, name);
			await (new (async function() {}.constructor as new (...text: string[]) => (console: unknown) => Promise<void>)("console", `"use strict";\n${native}`))(spoken);
			assert.deepEqual(logged, said, name);
		}

		// What the host keeps for what the program does later is there when it does it, after an await as in a callback.
		let kept = "none";

		logged.length = 0;
		await run(await program("context.ts", [
			"async function handle(name: string) {",
			"\tenter(name);",
			"\tawait undefined;",
			"\tconsole.log(name, current());",
			"}",
			"",
			"await Promise.all([handle(\"one\"), handle(\"two\")]);"
		]), {
			"globals": {
				"console": console,
				"current": () => kept,
				"enter": function(name: string) {
					kept = name;
				}
			},
			"context": {
				"capture": () => kept,
				"within": function(captured, then) {
					const before = kept;

					kept = captured as string;

					try {
						return then();
					} finally {
						kept = before;
					}
				}
			}
		});
		assert.deepEqual(logged, [
			["one", "one"],
			["two", "two"]
		]);
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}
