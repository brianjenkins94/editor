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
  `node:assert/strict` or `fetch` yet. `pre-cut`'s were unenv's throughout, with Node's own code from
  npm where there is some (`builtins.ts`, `unenv-resolve.ts`, `npm-util.ts`, `shims/timers.ts`, `shims/util-types.ts`),
  and a run had a global object of its own (`run-global.ts`).
- **crypto's `generateKeyPairSync`.** site's `gate.ts` test makes an Ed25519 key with it, which almostnode's crypto
  doesn't have, nor did `pre-cut`'s. WebCrypto's is async, so it takes a curve library, as `@noble/curves`, beside
  the `@noble/hashes` crypto already uses.
- **An edit reaches the next run.** An edit to `run/worker.ts` or to tsval reaches a run only once the dev server
  restarts: on 2026-12-07 `queueMicrotask`, handed to the program at 18:11, was still undefined in a run at 18:17, and
  defined after a restart, though the server was serving the new `worker.ts`.
- **A package's pin before the first run.** Twice on 2026-12-07, the first run in a freshly seeded workspace said
  *Cannot find module* (`isomorphic-git`, `typescript`), and a later run found it: Run File's installer reads the pins
  as its worker starts (`run/install.ts`), and they may not have been resolved yet.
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
- **A CommonJS package's namespace.** tsval's `import()` and `import *` hand back a CommonJS package's raw exports, and
  only a default import checks `__esModule` (`tsval/src/module.ts`). So `(await import("typescript")).default` is
  `undefined`, as capabilities' `reach.ts` and `typed.ts` tests use it. almostnode's own dynamic import wraps
  `{ default, ...exports }`.
- **`process.exit` ends the program.** almostnode's `process.exit` throws a plain `Error` (`shims/process.ts`), and
  tsval lets the program catch it: `try { process.exit(3) } catch {}` keeps running, though F-45 says the program
  ends with that code, as Node's does.
- **Timers through almostnode.** `setImmediate` and `timers/promises` call almostnode's patched `setTimeout`, which
  tsval doesn't know as a timer (`tsval/src/timers.ts`). So a run doesn't wait for them.
- **A package transpiled once.** almostnode sends any CommonJS file that mentions `import` or `export`, comments
  included, through `ts.transpileModule`, then parses it again with acorn, and its cache belongs to a `Runtime` made
  for each run. `typescript.js` alone costs about 2.5 s a run.
- **`node:test` mapped once.** Run File's worker maps it in the `Runtime`'s modules and again in `load`
  (`run/worker.ts`), which also maps `@playwright/test`, so a package that requires `@playwright/test` gets npm's copy.
- **A second run of hub's model.** In one editor session, hub's `model.ts` passes under Run File in 79 s, another
  file runs after it, and hub's model again never answers: no result, no *still running* at 300 s, the page and its
  worker idle, and the harness's own 330 s timeout doesn't fire either (2026-12-07, twice). tsval runs it three times
  in one process in Node, through Node's `setImmediate` and through a `MessageChannel`.
- **tsval faster still.** hub's model, 1,000 worlds, takes 29 s under tsval in Node and 79 s under Run File, against
  2 s in Node. What's left is spread thin (GC 5%, `evaluate` 4%, `invoke` 3.5%). `pre-cut`'s next step was never
  built: `bench/compile-ceiling.ts` turned a program's functions into JavaScript functions, with names resolved to
  slots, and measured 3.7–12.7× over its interpreter.
- **tsval's tests under tsval.** Run as a program, its purity test names an unseen call `(a host function)` where Node
  names it `join` (`tsval/src/purity.ts`), and the run ends there.
- **Two modules tsval runs otherwise than Node.** Under tsval, hub's `index.ts` test of a request across a link times
  out (`rpc "add" timed out after 15000ms`), and editor-api's `evidence.ts` `placedIn` places nothing at the first
  line, where Node places what two users reached. Both pass in Node.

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
- **A Variables view that can't hang.** `run/debug.ts` checks `paused` when a question is asked, but stores it later
  in a chain that `resume` doesn't reset. A question the program runs past never settles, and every later scopes or
  variables request waits behind it.
- **An agent's run and the person's breakpoints.** `run.file` starts with debugging and listens only for an ask
  (`run/index.ts`). So a breakpoint stops an agent's `script_run` or `runs_tests`, which reports "still running", and
  a debug toolbar appears for the person.
- **One caller's options.** `runInWorker` has had one caller since D-15, which always passes the hub and the
  debugger's fields, so `run/index.ts`'s no-hub and `told` branches and `worker.ts`'s matching checks don't run. The
  cross-origin isolation check is written three times (`run/index.ts`, `run/debug.ts`, `workbench/node-runner.ts`).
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
- **Everyone not signed in is `local`.** Two people who aren't signed in, on the same browser and OS, share one
  evidence folder, and each keep drops the other's entries (`workbench/runs.ts`).
- **One run, one id.** `workbench/running.ts` and `workbench/runs.ts` each make an id. Run File registers in both,
  F5, live runs and Run Spec only in the first, so `runs_list`'s ids match nothing in `.silo/runs`, and F5 and live
  runs never show in the status bar. F-40 says there's one place.
- **A live run's outcomes.** A live run skips every write, so a test it runs can fail (capabilities' `gate.ts` inline
  test does, on `mkdtemp`). Run File keeps that outcome, and its partial reach in place of Run File's own. F-59 keeps a
  live run as a run; its outcomes shouldn't count.
- **Evidence read once.** backlog's `load` parses each evidence file once for each test that reached it: about 4,000
  parses of 192 files for 32 tests.
- **One `blobOid`.** Evidence and envelopes join on it, and it's written four times: `bablr/parses.ts`,
  `extensions/margin/runs.ts`, `workbench/git-engine.ts` and `build/coverage.ts`.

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
- **A failed preview ask.** `workbench/preview-gate.ts` holds a rejected ask, unanswered or with no responder, as a
  deny until the dev server stops.
- **Test routes after a restart.** The shell sends `playwright.routes` only when routes change, and the service
  worker's relink doesn't ask again, so after it restarts a test's `page.route` is bypassed.
- **A preview's traffic kept apart.** The service worker's probe names a preview's requests `net:<host>`
  (`editor-api/src/probes.ts`), which the architecture model doesn't declare, with a label for each method and path,
  kept forever and sent whole on every sync.
- **The dev server's unused half.** The editor uses almostnode's dev server's constructor, `setHMRTarget`,
  `handleRequest`, `recompile`, `notifyChange` and `stop`, and fakes a window for HMR. `start`, `isRunning`, `getPort`,
  the watcher, the `hmr-update` event, the EventEmitter base and the jsx options aren't reached (about 90 lines).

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
- **The Margin's calls capped.** `run/values.ts` sends every call before its cap, the Margin keeps every one, and
  groups them again on every redraw (`extensions/margin/values.ts`'s `rowsOf`), so a helper called 100,000 times
  freezes the extension host.
- **What a trace read.** The Margin fills a trace's inputs from `effects` events the debugger never sends, so every
  trace's inputs are empty, and two runs that read different files fold into one.

### 11. Refine what's back

Code that contradicts a decision comes first:

- **Reach on a line, not a token** (D-10). `bablr-language-ts/lib/anchors.ts` lets a token inside a line stand for
  it, so a `return {` line's reach sits on "the Nth `return` keyword". Duplicates are numbered across the whole
  document, so a `return` added above moves every later one's reach. 858 of 6,577 span lines in `.silo/evidence` are
  such ordinals, and more are kept with every run.
- **The fs gate's two ways around** (D-16). Run File gates only what `load` returns (`run/worker.ts`), and
  `process.getBuiltinModule("node:fs")` and `module.createRequire(…)("fs")` reach almostnode's `fs` ungated.
- **Bundles without tests** (CLAUDE.md, *Code*). `build.ts`'s workbench and worker builds leave out `inlineTests()`,
  so `dist/workbench.js` holds 31 `isEntry` blocks and loads the tarball, BABLR and vscode stand-ins, and coverage
  counts them. One plugin list serves all four builds.
- **Frozen records** (D-9). `editor/bablr/fast-freeze.ts` makes `Object.freeze` a no-op in the BABLR worker, so
  records are frozen in Node's tests but not in the editor, while `deepFreezeRecord` still walks every one. D-9 or the
  file changes.
- **Ways in derived only** (CLAUDE.md, *Prose*: store what's decided, derive the rest). No record has a `ways` field,
  and backlog derives a way in's feature from the registering file's owner. silo's check, `featureOfWay`, History's
  `claiming` and `workbench/decisions.ts` still read a stored one, and `extensions/history/workspace.ts` restates
  backlog's `covers`, `ancestry`, `nearest` and `ownersOf`.

Then what's back but wrong:

- **One stdin for each program.** `workbench/node-runner.ts` keeps one `typing` slot for every terminal and task, so
  what's typed in one terminal goes to a program started in another.
- **A BABLR worker that throws is replaced.** `editor/bablr/index.ts` starts a new worker without stopping or
  unlinking the old, so both serve `bablr.*` and write the cache.
- **Loads in order.** `workbench/project.ts` doesn't chain a load to the one before, so loading one repository and
  then another lets the first's clearing delete the second's folders.
- **`.gitignore` and the git panel.** A changed `.gitignore` refreshes only its own row, so files it now ignores stay
  listed until a commit, though an agent's `git_status`, which asks for the whole, doesn't list them.
- **capability-confirm reads less.** It parses every run file on each watcher event, with no settle, and keeps every
  code file's text for the tab's life (`workbench/capability-confirm.ts`).
- **`DEV_HUB_PORT` on both sides.** debug-mcp reads it, but the page always connects to 7378 (observability's
  `DEBUG_MCP_URL`, `editor-api/src/probes.ts`), though debug-mcp's relay says to set it for both.
- **The node runner's hooks.** Nothing reads `runId`, `onListening` or `env`, and `attached` is always true
  (`workbench/node-runner.ts`). A service started by `node.ts` never gets a port, which `tasks.ts` waits for.

Then what can go, or is written twice:

- **Code nothing reaches.** The page tools' approval protocol, since no tool calls `confirm` (D-16):
  `app/tools/host.ts`'s `Ask`, its catch in `page-tools.ts`, debug-mcp's side in its `page-tools.ts`, and observability's `PageToolAsk` and
  `askOf`, about 90 lines. hub's message causality (`cause`), which nothing reads since `flows.ts` went, about 50.
  observability's WebRTC and data-channel probes, for traffic no editor realm makes, about 180, with `rtc:` in the
  architecture model's dynamic prefixes. bablr-language-ts's `editGroups` chain, with `Bablr`'s `editGroups`, `spans`
  and `stripped`, about 290, which `export.unused` misses because each name appears in another file. api's tripwire
  report-only mode, past its `ENFORCE_FROM` since 2026-10-26, about 45. `notes.on`, which `workspace-tools.ts` asks on
  every agent edit and nothing registers, about 35. almostnode's `sharesPage` and its empty `initChildProcess`.
- **Written twice.** The kill switch and the narrower switches, one mechanism (`api/src/maintenance.ts`, admin's
  `maintenance.tsx`), about 70 lines. editor-api's `LoadedPackage` and `Effect`, field for field util's
  `silo/evidence`. `shared/architecture-model.ts`'s `subjectMatches`, beside hub's `matches`.
- **The API's tests.** Ten test files spend 155 to 227 lines on their own sign-in before their first test, which
  `test/helpers.ts`'s `testBrowser` does for 11 others (all but the secrets, the worker and a refresh). Some pin row
  counts, an audit sequence or a message's wording rather than a `why`.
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
- **debug-mcp listens on every interface.** `debug-mcp/src/server.ts` listens with no host and lets in a request with
  no Origin, so a machine on the same network can subscribe to every page tool call, answer it first, or register
  tools the agent reads. It listens on 127.0.0.1.
- **Two tabs refreshing at once sign out.** `api/src/grant.ts` counts a second refresh of the same token as reuse,
  and revokes before it checks the key. util's auth client serializes a refresh only within a tab, and tabs share the
  tokens.
- **Guess limits that hold.** Passwords, second factors and action codes read the tries left, then write `tries - 1`
  from that read (`api/src/password.ts`, `mfa.ts`, `action-codes.ts`), so parallel guesses all pass and spend one try.
- **`Grant.flush` keeps what arrives meanwhile.** It reads `pending`, awaits D1, then deletes all of `pending`, so a
  step added while it waits is lost (`api/src/grant.ts`).
- **A sign-in's timeline keeps its newest rows.** `api/src/timeline.ts` orders by id ascending under its limit, so the
  rows that explain how a sign-in ended are the ones cut.
- **The proxy and the editor's own fallback.** When a clone fails, `shell/github.ts`'s `readRepo` asks for every blob
  at once. A sign-in may have 8 calls in flight, and the rest get 429, fail after util's two retries, and each writes
  an alerting row. A call the proxy doesn't allow counts toward the five denials that end a sign-in.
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
