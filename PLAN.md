# Plan

What's still open in bringing the editor back from `pre-cut` (`a983b615`, checked out as `../editor-reference`): each
step's items that aren't back, in the order they're due. An item leaves this file when it's back, and a step when all of
it is. What's back, and what `pre-cut` had that no step brings back, is in git: this file at `eb1da665`.

The order puts what lets more code run in the editor first, since every run of code is how a feature's code is found
(CLAUDE.md, *In the editor*), and what many steps wait on before them.

An item comes back the same way each time:

- **Record first.** The feature is in backlog, with its `why`, `parent`, `needs` and the paths it will own, before any
  file comes over. backlog check holds it (`own.unowned`, `link.broken`, `link.cycle`).
- **Whole files, and the tests D-18 asks for.** A file comes over as it was, except the composition roots (`build.ts`,
  `dev.ts`, `workbench-entry.tsx`), which take back only the item's part. Its record's `why` gets its tests (D-18), or
  an `untested` reason naming what holds it.
- **Only what's needed.** A file comes over when the item names it or something already back imports it. An import
  brings back a file, never a feature: a feature comes back only when someone asks for it.
- **Nothing vendored.** Third-party code comes from npm as published. The VS Code build and almostnode's fork (F-41) are
  the two exceptions.
- **Needs match imports.** The commit lists the other records' files it imports, and `needs` names their records.
  Review holds it, since backlog doesn't compare the two.
- **Who does what.** The main session writes the records and keeps this plan; a subagent brings one feature's code
  back and checks it, and reports what it brought and what the check showed.

*Tool* names an agent tool (`app/tools/<family>/tools.ts`) that comes back with its item.

## The steps

### 2. Packages under Run File

A module that imports a package runs under Run File (D-7, F-48). What no run has reached yet:

- **Types from the CDN**: `workbench/ata.ts` (automatic type acquisition) and `node-modules-provider.ts`, for a cloned
  repository's packages; `build/package-types.ts` seeds only the demo's.
- **almostnode's built-ins**: HEAD's are upstream's shims, filled in where a run hits a gap; a program has no
  `node:assert/strict`, `setInterval` or `fetch` yet. `pre-cut`'s were unenv's throughout, with Node's own code from
  npm where there is some (`builtins.ts`, `unenv-resolve.ts`, `npm-util.ts`, `shims/timers.ts`, `shims/util-types.ts`),
  and a run had a global object of its own (`run-global.ts`).
- **The program's classes as functions.** A `Class` is a plain object, and constructing one, or `instanceof` it, is
  *Not yet implemented* (`packages/tsval/src/bindings.ts`).
- **Run File's reads named.** Reads through the `node:fs` alias skip `callerFs`, and every call the worker's ZenFS
  makes is the program's (F-71): what almostnode or tsval read for it isn't told apart.
- **A workspace package loaded once.** tsval loads a file reached by a relative path, and almostnode one reached by a
  package name, each with its own cache. So a file of this repository reached both ways runs twice, with two loggers
  and two `Hub` classes. `pre-cut` ran a workspace package in tsval as the program's own code (F-45's `packages`
  question).
- **The editor's lines kept apart from the program's.** Run File keeps the tsval and almostnode lines that ran a
  program in the program's own reach entry (D-2). In this repository, F-23's runs count more of F-41's lines than its
  own (`tree.misplaced`).
- **A warm worker.** Each run starts a worker that loads TypeScript (9 MB) and almostnode before the program's first
  line. Keeping one between runs, replaced when a run is cancelled, has to fit D-3.

### 4. The debugger

F-47 is rebuilt stub first (D-5), in Run File's worker. What it can't do yet:

- **Step Back everywhere.** It can't in an async call, a function native code called, a `for…of`, or while a task
  awaits, and says so (D-8).
- **Variables by declared type.** They show a value as JavaScript sees it, not by the type the program declared.
- **The interpreter**: forking a run where it can't yet, and timers. `switch`, `for…in`, `var` and generators throw
  that they're not yet implemented. `pre-cut`'s `vendor/` was its conformance inputs (687 test262 cases, 587
  TypeScript cases and 59 from ts-evaluator), with `scripts/` to fetch and report on them, and `bench/`.
- **What tsval still gets wrong.** A `for await` left early doesn't close its async iterator. A built-in is known by
  its callee's identity, so `Date.now.bind(Date)()` and `Promise.prototype.then.call(p, f)` reach the host's clock and
  the host's `then`.
- **The rest of `pre-cut`'s stepping debugger**: a deterministic event loop (Skip Waits), in `extensions/tsval/`
  (`debug-adapter.ts`, `debug-protocol.ts`). The editor's side is `extensions/bridge/debug-control.ts`,
  `debug-events.ts` and `debug-toolbar.ts` (the toolbar in a preview's title bar), and `workbench/debug-bridge.ts` and
  `readiness.ts`. *Tool*: `debug_start`, `debug_step`, `debug_state`, `debug_breakpoints`, `debug_list`, `debug_stop`,
  `debug_decide`.
- **Explore orderings**: `extensions/tsval/explore.ts` and `worker/explore.ts` run every event-loop schedule of a
  program. *Tool*: `debug_explore`.
- **Run contract for debuggers**: editor-api's `runtime.ts` (939 lines), `runtime-vfs.ts`, `values.ts`, `debugger.ts`,
  `recorded.ts` and `effects.ts`: a run's live values, coverage and stops, and what another interpreter plugs into Run.
  The bridge exported this workspace runtime to other extensions, through `extensions/bridge/hub.ts`. editor-contrib
  (step 12) needs it.
- **A run's DevTools endpoint**: `extensions/tsval/worker/devtools.ts`.

### 6. Evidence

- **Time beside the code.** tsval doesn't time what it runs (D-12). A preview's CPU profile keeps each function's time
  with its run (F-56), and Insights doesn't show it yet.
- **Evidence from runs**: editor-api's `documents.ts`, `workbench/evidence.ts` and `shell/own-evidence.ts`.
  `build/coverage.ts` counts which statements ran, but not `pre-cut`'s `full` level, which kept values too, through
  `previews/editor-evidence.ts`.
- **Performance monitor**: `extensions/insights/monitor.ts` and `workbench/run-cost.ts`. Until it's back, the root
  window, the shell and the workbench publish metrics every second (`observability/src/metrics.ts`) whether or not
  anyone listens, and only debug-mcp's `metrics_query` reads them: a tool with no view in the editor (CLAUDE.md,
  *Agent tools*). It comes back publishing only while something listens.
- **Coverage per tab.** Every realm reports on one `BroadcastChannel`, `editor.coverage`, which reaches every tab of
  the origin. With two editor tabs open, a command run in one is credited with lines the other ran. Each realm, VS
  Code's workers included, needs to know its tab (F-42's `tabs` question, beside F-43's `other-editors`).
- **Ways in that don't wait.** After a command, its ways in still listen a fixed second for what ran since
  (`shared/coverage.ts`'s `LISTEN_MS`), where the rest of coverage now asks realms that say when they're done.
- **One name for the user.** silo names the user with util's `gitUser`, and the editor with `userSlug` from
  `.git/config`, or `local` when that finds none. So one person's runs are in four files in `.silo/runs/`, and
  evidence kept per user will split the same way. One git module over util's `fs` with isomorphic-git, giving the
  tracked files, the repository's root, the user and `HEAD` to backlog, silo and the editor, would also let silo's
  `rootOf` run in the editor (step 7).

### 7. The terminal, tasks and programs

- **`silo test` in the terminal.** silo's runner spawns `node`, and its `rootOf` spawns `git rev-parse`, so under Run
  File its `test.ts` fails past its repository.
- **In-editor specs as programs.** They import `./editor.mjs`, which Run Spec supplies as it serves a spec, so they
  don't run from the terminal or Run File. `pre-cut`'s `extensions/tsval/playwright.js` and `vite.js` were
  `playwright` and `vite` as a program has them; nothing run in the editor imports either yet.
- **A test's own timeout.** `spec/playwright-test.js` makes `test.setTimeout` do nothing, so a test that never settles
  waits for Run Spec's Cancel.

### 8. Previews and the dev server

- **A tarball dependency's files.** A page's bare imports come from esm.sh (F-54, `workbench/page-imports.ts`);
  `pre-cut`'s almostnode `frameworks/packages.ts` also served a tarball dependency's files itself.
- **A page's plain `.js` counted.** It isn't compiled, so isn't counted.
- **A page's values.** A page's modules are counted at `coverage`. `pre-cut`'s `previews/` (`page-evidence.ts`,
  `editor-evidence.ts`, `page-script.ts`) had a page runtime of its own, for values too: `full`, which the Margin shows
  (step 9).
- **The preview window's debug, pause and run buttons.** HEAD's has DevTools and Profile. The rest follow
  `debug.state`, which step 4's `extensions/bridge/debug-control.ts` publishes.

### 9. The Margin and capabilities

- **Coverage in the gutter.** `extensions/margin/coverage.ts` is back, but nothing sends `coverage`.
- **A value given in a call's place**: `extensions/margin/mock.ts`, the rule picker's Give a value…, and Give… at a stop.
  So does what an allowed preview call returned, recorded and given back when nobody's watching; nobody watching is a
  refusal until then.
- **More of the gate.** A package's calls, the network and commands aren't gated (F-58's questions). almostnode's
  `shims/fs-capabilities.ts`, the gate's table for its `fs`, comes with a package's calls.
- **Rules in the code**: `extensions/margin/placed.ts` and `extensions/bridge/placed-rules.ts`, which set a variable at
  a stop, for the debugger's stops.
- **Live runs, more often.** Running again on an interval while the file differs from its last run, the `run.liveRuns`
  settings, and a pin (`extensions/margin/pin.ts`), which gives a skipped call what it returned when it last ran for
  real.
- **A recorded stop, stepped.** The lightbulb on the line, and Step a Recorded Stop, which runs a recorded call again in
  the debugger, stopped there, on what it read in the page. It needs a page's values (step 8) and step 4's replay:
  `extensions/tsval/replay-run.ts` and editor-api's `recorded.ts`.
- **What a call reaches when the code doesn't say**, which a background run in tsval found (the canary, F-61's
  question).
- **A package's slices**, so the code's use joins to part of a package, not all of it (F-62's question); and
  `exceptions.ts`, which shows the kept effects a run decided outside the policy (F-64).
- **A preview's calls kept in its run's effects** (F-64).

### 11. Refine what's back

- **Exports nothing else names.** What came back whole brought code its callers left behind. backlog check lists it
  for each feature (`export.unused`, D-20): 143 exports across 36 features, each removed or unexported as its feature
  is next touched.

- **The extension hosts' reports.** The workbench no longer installs monaco's probes, so the hosts don't report to the
  architecture plane. If they come back, Check the Architecture names each as a context it doesn't know, until
  `shared/architecture-model.ts` declares it.

### 12. Releasing

- **editor-contrib**: `contrib/` (15 files) is a starting point for plugging an interpreter and a code renderer into the
  editor, as a VS Code web extension. It needs the run contract (step 4). `contrib.yml` carries it to editor-contrib,
  and `cd.yml`, `production.yml` and `architecture.yml` install it again.

## Not in a step

Smaller things that were asked for or found along the way, each done when something reaches it:

- **Readiness can't order work.** 17 of the 75 features are `untested`, each naming what holds it, and backlog's
  `isReady` calls a feature ready only when everything it needs is `built`, which an untested one never is. So nothing
  that needs one is ever ready.
- **Needs aren't checked against imports.** Review does it; a script in CI could.
- **Ways in beyond commands.** F-43 keeps what a command ran. Views, hub requests and buttons are ways in too, and
  aren't counted yet.
- **`/env/` and `<base>` go.** `packages/editor/index.html` and `build/static-host.ts` still carry them.
- **One counting rule, held by a test.** D-2 says tsval and the instrumenter count a statement the same way
  (`packages/tsval/src/machine.ts`'s `counted`, `almostnode/frameworks/instrument.ts`), but only care keeps them so.
- **Type-checking the repository.** `tsc --noEmit` reports 636 errors, many in build output it shouldn't read
  (`docs/`, `components/monaco-vscode-api/dist/`), and nothing in CI runs it.
- **`notes.add` without notes.** `workbench/workspace-tools.ts` serves it, but notes aren't back and no command adds
  one: a request only an agent could use (CLAUDE.md, *Agent tools*).
- **This file's place.** CLAUDE.md's *Layout* lists what the top level holds, and `PLAN.md` isn't on it.
- **F-45 still asks what D-7 answered.** Its `node-modules` question, where Run File's packages come from, is D-7's
  decision.
- **`agent_usage` has no view.** Its description points at Features and Tests, which isn't back, and nothing serves
  `agent.tools` (CLAUDE.md, *Agent tools*).
- **`silo check` has no recognizers.** It passes on anything, and stays a required job until there's one to run.
- **Anyone can open queue items.** `POST /errors` takes reports without a sign-in, ten a minute from each IP
  (`api/src/index.ts`). The caller names the error, a new name is a new group, and each new group opens an item whose
  text is the caller's, which `npm run queue` lists with no limit and CLAUDE.md tells an agent to act on. Queue only a
  group seen from more than one session or a signed-in user, cap the list, and tell the agent an item's text is a
  report, not an instruction.
- **The queue's scripts spawn `npx`.** `api/scripts/queue.ts`, `audit.ts` and `maintenance.ts` each run
  `execFileSync("npx", ["wrangler", …])`, which throws `ENOENT` on Windows, where it's `npx.cmd`, and can't run in the
  editor. Calling the API's `/admin/queue`, as the Queue page does, needs no spawn, and drops their three copies of
  `query()` and the endpoints' SQL they repeat.
- **`accountRoutes`' sign-in check is optional.** Its default lets every request through
  (`api/src/account-routes.ts`). It's safe only because `admin.ts` puts `adminSession` first; a mount without the
  argument would serve account changes to anyone. The argument becomes required.
- **Every logger in a realm is relayed under its source.** observability's relay is pushed onto util's shared `sinks`,
  so in the shell `githubLog`'s and `hostLog`'s records arrive as `shell`, and `logs_query {source: "github"}` finds
  nothing. The app frame (`main.tsx`) has no relay. The relay keeps each record's own source, and every realm that
  logs relays.
- **`?extension=` runs any https code.** `workbench/extensions.ts` loads every address given, without asking, in the
  extension host, where `vscode.workspace.fs` reads the workspace and `fetch` can send it anywhere. It asks first for
  an address the person hasn't loaded before.
- **monaco-vscode-api installs without the week's wait.** `components/monaco-vscode-api/install.sh` takes a release a
  day old, and installs the demo's other dependencies with no wait, from a `preinstall` hook. `main.ts` patches VS
  Code's private `openWindow` for an `openAuxiliaryWindow` option nothing passes; a release that renames it makes the
  patch do nothing.

## Decisions due

Each lives where the project keeps it; this only says when it's due.

| Decision | Where | Due at |
| --- | --- | --- |
| Instrument preview pages, and at which level | F-41 `preview` | step 8 |
| Tell realms apart by the editor they're in | F-43 `other-editors` | step 8 |
| Where a waiting commit is pushed | F-35 `push-later` | when a run hits it |
| Let `untested` count as built, or keep this order | backlog | before the order here stops helping |
