# tsval

A **stepped, stack-based, TypeScript-AST interpreter**. It walks the native TypeScript compiler AST
(`ts.SyntaxKind`) and executes it on an explicit continuation-stack VM — not host recursion
— so it can single-step, pause/resume, and snapshot/fork execution state.

This package is the interpreter only. It exposes the seams a host builds on — a host-boundary
guard that sees every value and every callable crossing from the host, an `import` resolver, an
async-invocation hook, fork, breakpoints, an optional TypeChecker — and takes no position on what a
host does with them. How the editor hosts tsval is in `packages/editor` (RUNNING.md; RUNTIME-EVIDENCE.md, *Live
values*); how its modules load is *Modules*, below.

## Requirements

Node ≥ 24 (runs `.ts` natively — no build step).

```bash
npm install
npm test            # unit + differential oracle
npm run typecheck   # tsc --noEmit
```

## Usage

```ts
import { interpret, createVM } from "./src/index.ts";

// Run to completion (returns the last expression's value).
interpret(`const a = 1; const b = 2; a + b`); // => 3

// The guest sees only the standard built-ins unless a host adds more.
const seen = [];
interpret(`fetch("https://x")`, { globals: { fetch: (u) => seen.push(u) } }); // without `globals`: ReferenceError

// Single-step and inspect the machine between steps.
const { vm } = createVM(`const n = 1 + 2; n * 10`);
while (!vm.finished) {
  vm.stepStatement();          // or vm.step() for one unit of work
  console.log(vm.values, vm.frames.length);
}
vm.completion; // => 30
```

## Supported surface

tsval runs **strict-mode ECMAScript plus erasable TypeScript** — the language a TypeScript *module*
is written in, and the surface Node's own type-stripping accepts. Anything outside that is refused
**loudly** (a `TsvalInternalError` naming the construct), never silently mis-run:

- Strict-mode semantics throughout: top-level and plain-call `this` are `undefined`; assigning to an
  undeclared name is a `ReferenceError` (no implicit globals); a function declaration in a block is
  block-scoped; `undefined`/`NaN`/`Infinity` are read-only.
- Out of scope by policy: sloppy-mode-only behavior (`with`, implicit globals, function-in-block
  lifting), legacy `experimentalDecorators` (non-standard; standard TC39 decorators are not modeled
  either, and sharing their syntax is exactly why neither is half-implemented), parameter properties,
  `namespace`, `import =`.
- Retained non-erasable construct: `enum` (runtime-emit, differentially verified against `tsc`).
- **A program sees only what it is given.** The default global object is ECMAScript's standard
  namespace (`standardGlobals()`: `Object`, `Math`, `JSON`, `Promise`, `Intl`, …) and none of the
  host's — no `process`, `require`, `fetch`, timers or `console`, and no `eval`. A host adds what it
  wants through `globals`, supplies a whole realm through `globalObject`, or asks for the host's
  real `globalThis` with `realGlobals: true` (what the differential oracle does, for parity with Node).
- **An error's stack is the program's** (`src/stacks.ts`): an error it makes — `new Error`, a class extending one, a
  built-in's it catches, `Error.captureStackTrace` — has its own frames, not the interpreter's, in V8's format and
  told when first read; with stepped async, an `await` goes back to what waits on it (`at async …`).
  `Error.prepareStackTrace` gets V8's call sites (`getTypeName`, `getFunctionName`, `isAsync`, …), and
  `stackTraceLimit` is kept to. Not there: built-ins' own frames (`at JSON.parse (<anonymous>)`), and where a frame
  evaluates a simple expression whole, its column is the expression's start rather than the part that threw.

Not refused, though V8 refuses them: what V8 calls early errors and TypeScript leaves to its binder and checker. A file
the parser rejects fails at its load, as in Node; but `let a; let a;` runs on, a stray `break` ends the file there, and
a malformed regular expression throws only when it's reached. TypeScript's checker reports all three (2451, 1105, 1005)
on a one-file program with no lib, 13 ms for seven lines: a check before a file runs, only for its grammar codes and
2451, since others vary with the options and would refuse a valid program.

The differential oracle runs Node in strict mode with an undefined receiver to match.

## Host seams

```ts
import { interpret, createVM } from "./src/index.ts";

interpret(code, {
  hostGuard: {
    sanitize: (value) => value,                 // every host→guest value crossing (property reads, returns, awaited values)
    beforeCall: (callee, thisArg, isNew, site) => callee, // every host callable the guest invokes: replace, wrap, or refuse;
                                                    // `site` = the callsite node and the evaluated args
  },
  resolveModule: (specifier) => namespace,      // what `import` / `import()` resolve to
  onAsyncFiber: (promise) => {},                // every async function / async-generator invocation
  steppedAsync: true,                           // async code on the main stack, steppable (below)
  eventLoop: { now, seed, pace: "real" },       // …with a deterministic event loop of its own: timers, clock, random (below)
  builtins: new SharedBuiltins(),               // the program's changes to the built-ins in place only while its code runs (below)
});

const { vm } = createVM(code);                  // { vm, sourceFile } — the typed layer returns the same shape plus the checker
vm.runUntil((m) => m.steps > 1_000);           // step budgets, breakpoints (vm.location, vm.breakpoints)
const fork = vm.fork();                        // an independent copy of the machine state, mid-expression if need be

// Type-aware — a separate, opt-in layer (`@brianjenkins94/tsval/typed`); the interpreter itself knows no
// TypeChecker. A guard's callsite then carries the static types (returnType(), signature(),
// argumentType(i)), so it can answer a host call with a stand-in shaped like the call's DECLARED result.
import { createTypedVM } from "./src/typed.ts";
const { vm: typed, checker } = createTypedVM(code, { hostGuard: { beforeCall: (callee, _t, _n, site) => (site.returnType() ? () => shapeFrom(site) : callee) } });
```

With `steppedAsync`, async code runs where a host steps: an async function runs on the main stack until its first
`await`, where its frames are cut off as a pending fiber; when what it awaited settles, the fiber is a job the machine
resumes once its stack is empty, in the order things settled. A guest callback handed to a host promise
(`then`/`catch`/`finally`) is a job too, and a top-level `await` suspends the program the same way. The promise jobs are
the machine's own (src/promises.ts): a promise the program makes is a host Promise — a package's and the program's pass
the same `instanceof` — but its state is kept by the machine too, and what reacts to it (`then`, `await`, a thenable
it adopts, `queueMicrotask`, an async generator's requests, an async function called under a host frame) is a job in
one queue, in the order ECMAScript gives them. So the order is tsval's on any host — V8, or another tsval — and the same
as Node's (test/vm/promise-order.test.ts holds programs to Node's order; test262's async tests run stepped too). A
promise a package makes natively is the boundary: what reacts to it goes through the host's own `then`. So breakpoints,
`stepStatement`, `runToBreakpoint` and `fork()` reach into async code — a fork copies its pending fibers, and resumes
its own. With work pending and none ready the machine is `idle`: the host awaits `vm.whenSettled()` and steps on.
Without it (the default), fibers run on the host's promise queue, each to its next suspension at once.

```ts
const { vm } = createVM(code, { steppedAsync: true });
vm.addBreakpointsByLine(12);                   // a line after an await
for (vm.runToBreakpoint(); vm.idle; vm.runToBreakpoint()) {
  await vm.whenSettled();
}
```

With `eventLoop` (it implies `steppedAsync`) the machine has an event loop of its own, deterministic: `setTimeout`,
`setInterval`, `setImmediate`, their clears and `queueMicrotask`, with Node's ordering — the promise jobs, the machine's
own, then timers by due time on a **virtual clock**, each callback a steppable job on the main stack. The clock moves only
as timers fire (to their due time); `Date` and `Date.now()` read it, and `Math.random()` is seeded. So the same program
from the same `now` and `seed` runs the same way every time, and so does every fork: a debugger's step forward from a
stop it travelled back to goes the way it went. `pace` is what a wait costs — `"real"` (default) waits each timer's real
delay, `"fast"` none — never the order. The timers, clock and random generator are intrinsics acting on the machine
that calls them (a fork's guest code reaches the fork's), ahead of `hostGuard`.

```ts
const { vm } = createVM(code, { eventLoop: { now: 0, seed: 42, pace: "fast" } });
// setTimeout(() => log(Date.now()), 50) logs 50 — every run
```

A program's values are its host's, built-ins included, so what it does to them (`Array.prototype[Symbol.iterator]`
replaced) its host's code runs on too. With `builtins` (`src/shared-builtins.ts`) they're held apart: the program's
changes are in place while its code runs — an outermost step or run, a host's call into one of its functions — and the
host's own built-ins are back between, the program's recorded to be made again (`changed()` names them). The host's code
a step itself runs (tsval's, a package's) still sees them, and what can't be undone (a built-in frozen) stays
(`lasting`).

A promise a host call returns (a fetch, a file read) is **external**: the guest gets one of its own, settled only when
the result's arrival is delivered as an event between tasks — so nothing, not even `Promise.race`, sees it early. Where
several events could come next (two results in, or a result and the next timer), which does is a **choice**: the first by
default (results in the order they were asked for, then the timer), or `eventLoop.choose`'s, recorded in `vm.choices`,
and replayed by `eventLoop.schedule`. `explore` runs every schedule there is, depth-first, and returns the distinct
outcomes, each with a schedule that reaches it — a race is outcomes that differ (the editor's *Explore Orderings*).

```ts
import { createVM, explore, runToEnd } from "./src/index.ts";
const found = await explore(async (schedule) => {
  const { vm } = createVM(code, { globals, eventLoop: { now: 0, seed: 1, pace: "fast", schedule } });
  await runToEnd(vm);
  return { outcome: lines.splice(0), choices: vm.choices };
});
// found.outcomes: [{ outcome, schedule, choices, runs }, …] — run one again with eventLoop.schedule
```

Guest→guest calls never touch the host stack, so a guard cannot be bypassed from inside the guest;
`[].constructor.constructor` reaches the guard like any other read.

**Writes that escape a call** (`escapes`, off by default): told each write a call makes to a binding or object made
before it began — a module's variable, an argument, `this` outside its constructor, what a closure holds — directly or
through a built-in that mutates what it's given (`push`, `Map.set`, `Object.assign`), once for each call on the stack it
escapes (a getter's write is its caller's too). Scopes and objects are stamped with the call count as they're made, a
built-in's fresh array or object included. What a pure function never does: the editor flags one silo judged pure
(silo README, *Purity*). Each event has a `kind`: a `write`; a `nondeterministic` read (the clock, random numbers, the
event loop's included); an `effect` (a timer set, or what the embedder tells through `impure()` for the host functions
it `watches`: its console, its stand-ins); or `unwatched`, a call into a host function that's neither one of
ECMAScript's built-ins nor watched — code it can't see into. `called` is told each guest call as it begins: with
`escapes`, how often a function ran, impure or not.

## Modules: almostnode resolves, tsval evaluates

How the editor finds and runs a program's modules, the same way whether it's run or debugged: one module system, so
resolution, `exports`, extensions, cycles and the cache can't disagree between two, and every program file is stepped.

**almostnode is the runtime**: module resolution, the graph and the cache, for a run and a debug run alike. **tsval is
an evaluator** it hands the program's own files to — files under the workspace, outside `node_modules`. Packages and
built-ins are native, never stepped; a program file always is, entry or not.

- **almostnode** (`Runtime`): `resolve(specifier, from) → { kind: "builtin" | "package" | "program", filename }`
  (Node's algorithm, callable on its own); `loadNative`; an **evaluator hook** for `program` files; and `register
  (filename, module)`, so a module tsval evaluated is one instance for everyone (a framework reading the user's config
  gets the program's `exports`). A package requiring a program file calls the hook synchronously, and tsval runs the
  file in a nested run, stepped only through a breakpoint in it. **Built-ins by who asks**: `require("fs")` from a
  program file in a debug run is the capability stand-in (inert, gated); from a package, the real shim with writes
  refused. The stand-ins are almostnode built-in overrides for program files.
- **tsval** (src/modules.ts): a machine over several files. A frame knows its file (`location()` is `{ file, line,
  character }`; breakpoints, `coverage`, `profile`, `trace`, `observe` and `throwSite` by file). A module frame's scope
  holds `module`, `exports`, `require`, `__filename`, `__dirname`. `require` is an intrinsic: a program file not yet
  cached is registered (its `exports` before it runs, so cycles see the partial one) and its frame pushed **on the main
  stack** — stepping goes into it and a fork carries it; anything else loads natively. ESM: program-file imports
  evaluate first, depth-first, each once, then bind, live; ES exports are getters on `module.exports`. The loader is an
  interface (`VMOptions.modules`: `resolve`, `loadNative`, `register`), so tsval knows nothing of almostnode; a host
  with none keeps single-file behaviour.
- **The editor's debug worker** starts the entry through almostnode with tsval as evaluator (loading almostnode costs a
  launch ~30 ms); the workspace buffer comes in the launch. Each file's values, cards, run log, coverage and evidence
  are its own (a live record per file; each file that ran folded into its own `.silo/evidence` file). One runtime setup
  (`shared/workspace-runtime.ts`) serves every run: one cwd, deploy base and built-ins, a listening server found and
  answered one way. What stays per run is policy (fs calls asked about, stand-ins) and its event loop.

**The event loop's boundary.** tsval's deterministic loop covers stepped code. A package's own async work (its timers,
its promises) runs on the host's loop: what a package does between the program's calls into it isn't the program's to
order. A package's callback into a program function runs as a nested job.

Limits: a default import is read once, when it links (named and namespace imports read live); a file's run log counts
its own steps, so a call's line in the importer doesn't include the work in the file it calls; capability stops and
placed rules are per file, armed as it loads, but `process.argv`'s row and Mock stay on the entry.

## TypeScript's own test cases

The TypeScript repository's `tests/cases/{compiler,conformance}` (Apache-2.0, ~12k programs, pinned
to the `typescript` version tsval uses) are wired in as differential *inputs*: they test the
compiler and assert nothing at runtime, so tsc's emit running in Node is the oracle and tsval on the
TypeScript source is the subject. Single-file, non-module, syntactically clean programs within the
supported surface are eligible (~5.3k); the agreement is 99.9%, with the remaining cases listed by
reason in `test/differential/ts-cases-gaps.ts`. Cases run in a child process, because some of them
were never meant to run (one spreads an infinite iterator). A 1-in-10 sample is checked in and runs
in `npm test`; `npm run ts-cases:fetch` and `npm run ts-cases:report` run the full corpus.

## Conformance: test262

The official ECMAScript conformance suite ([tc39/test262](https://github.com/tc39/test262), BSD-3)
is wired in as an oracle, with Node as the control. The supported-surface policy is applied as a
*filter* on its metadata: `noStrict`, `module` and `raw` tests, parse-phase negatives, and host-level
features are skipped by policy; everything else must pass, be inconclusive (Node fails it too), or be
a listed known gap (run as `todo`).

- `vendor/test262-sample/` is checked in: a deterministic 1-in-25 sample of the eligible
  `test/language` tests (~650), run by `npm test` as an always-on regression corpus.
- `npm run test262:fetch` pulls the full pinned checkout (98 MB, gitignored) into `vendor/test262/`;
  `npm run test262:report` runs all ~16k eligible tests and prints failures bucketed by directory and
  reason — the dev loop for finding the next bug.

Each side of each test runs in a **fresh realm** (`node:vm` context): test262 mutates builtins on
purpose, and tsval creates guest values with the guest realm's intrinsics so `[] instanceof Array`,
`Object.getPrototypeOf({})`, `"".constructor` and a generator's prototype chain agree with the
guest's own `Array`/`Object`/`String`/`%GeneratorFunction%`.

test262's language tests are *scripts*, so the runner passes the realm's global object as the
top-level `this` (`VMOptions.thisValue`) and installs `$DONE` as a global property; tsval's default
remains module semantics (top-level `this` is `undefined`, top-level bindings are not globals).
Current standing on the full pinned corpus: **99.9 % of eligible tests pass**; the remaining 11
failures all concern exact microtask ordering (`await` interleaving, async-generator ticks), which
follows the host promise queue without stepped async. With it the order is the machine's own, held to Node's (the sample's
async tests run both ways).

Every destructuring pattern, parameter list and catch parameter is compiled once to a small list
of plain-data ops run by a synthetic `pattern` frame; defaults, computed keys and member targets
are ordinary node frames above it, so `const [a = yield] = it` or `[o[await k]] = v` suspend like
anything else, and a fork taken in the middle of a pattern is ordinary frame state.

## Layout

- `src/` — the VM (`vm.ts`), the frame types (`frame.ts`), scope (`scope.ts`), front-end
  (`frontend.ts`); the per-SyntaxKind handlers live under `src/handlers/` by concern (registry,
  realm boundary, hoisting, iteration, references, operators, literals, functions, calls,
  generators, statements, classes, patterns) — `src/handlers.ts` registers them all.
- `test/differential/` — the differential oracle: tsval output vs Node output on the same program.
- `vendor/ts-evaluator/` — the test corpus of [ts-evaluator](https://github.com/wessberg/ts-evaluator) (MIT),
  differential-oracle input; nothing of it is shipped or imported.

## License

MIT.
