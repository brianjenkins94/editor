# Plan

The editor comes back until it's whole: what `pre-cut` did, run in the editor, and every file owned by a feature that
says what it's for. This plan is the order, the decisions each step needs, and what each step brings back from
`pre-cut` (`a983b615`, checked out as `../editor-reference`).

The order follows three rules, each from what the user has said the editor is for:

- **Runs in the editor first.** Everything is meant to run in the editor (CLAUDE.md, *In the editor*), and every run
  of code makes a run with what it reached, which is how a feature's code is found. A step that lets more code run
  there comes before one that only adds what it shows.
- **What many steps wait on comes first.** A decision that blocks five features is due before any of them.
- **Each step is the same three moves:** write the record, bring the code over from `../editor-reference` (or stub it
  first, for tsval and the debugger), make sure it works. Improving the code is a later pass, one feature at a time.

Each step keeps the records exact as code comes over, so every file arrives owned and nothing arrives that its step
doesn't need:

- **Record first.** The feature is in backlog, with its `why`, `parent`, `needs` and the paths it will own, before
  any file comes over. backlog check holds it (`own.unowned`, `link.broken`, `link.cycle`).
- **Whole files, without their tests.** A file comes over as it was, except the composition roots (`build.ts`,
  `dev.ts`, `workbench-entry.tsx`), which take back only the step's part. Its record gets an `untested` reason until
  step 10.
- **Only what's needed.** A file comes over when the step names it or something already back imports it.
- **Nothing vendored.** Third-party code comes from npm as published. The VS Code build and almostnode's fork (F-41) are
  the two exceptions.
- **Needs match imports.** The commit lists the other records' files it imports, and `needs` names their records.
  Review holds it, since backlog doesn't compare the two.
- **Split for the reader.** A feature gets subfeatures where its parts do things a reader would look up separately; a
  package that does one job (the API, the VS Code build, contrib, backlog, silo) stays one feature.
- **Who does what.** The main session writes the records and keeps this plan; a subagent brings one feature's code
  back and checks it, and reports what it brought and what the check showed.

A step's list is what `pre-cut` had that HEAD doesn't, read from the code. A path ending in `/` is a whole folder.
*Tool* names an agent tool (`app/tools/<family>/tools.ts`) that comes back with it. A step's entry leaves the plan when
it's back, and the step when all of it is.

## Where things stand

The first plan's nine steps are done: the cut and the reference copy, the static host, the hub and realms, the
workbench, the extensions and the bridge, Playwright in the editor, git, the API and GitHub, and the agents (F-1 to
F-39). After them, tsval (F-44) and the debugger (F-47) came back stub first, almostnode (F-41) as a fork, and Runs,
Coverage, Ways in used and Run File (F-40, F-42, F-43, F-45). D-1 to D-7 record what was decided on the way.

2,106 of `pre-cut`'s 2,490 files aren't in HEAD. 409 of them are code outside tests, vendored inputs and records, six of
those the packages' `tsconfig.json`s that HEAD leaves to the root's. The rest are tsval's vendored test inputs (1,333),
the test suites (357) and records (7).

23 files outside almostnode and tsval are in both trees but shorter in HEAD. The ones that lost the most are
`shell/preview-windows.tsx` (242 lines), `workbench/workbench-entry.tsx` (206), `build.ts` (195), `shell/git-panel.tsx`
(129), `eslint.config.js` (127), `extensions/bridge/package.json` (108), `extensions/bridge/extension.ts` (82),
`build/coverage.ts` (74) and `workbench/project.ts` (60). What they lost is the wiring for the steps below, and it
returns with them.

What the first plan left open:

- **contrib** didn't come back. It was to follow step 8; here it's step 12.
- **almostnode came back as a fork**, where the plan said "the published npm package or not at all". CLAUDE.md says
  why, in *The rebuild*.
- **The hosted service can't be released from main.** The API is back (F-31), but `cd.yml` and `production.yml` aren't,
  and `packages/api/package.json` deploys only to dev. Pages' tarballs (hub, editor-api, observability) are as they were
  at the cut. Step 12.
- **Readiness can't order work.** 37 of the 47 features are `untested`, and backlog's `isReady` calls a feature ready
  only when everything it needs is `built`, which an untested one never is. So nothing that needs one is ever ready.
- **Needs aren't checked against imports.** Review does it; a script in CI could.
- **The test strategy** is still to come (step 10).

## The steps

### 1. Runs are appended by who ran them (D-6): done

Reach is kept a file a person (`6d09f086`), the editor as used keeps its envelope in `.silo/local/runs` (`ac8d310c`),
silo keeps its runs through util's `appendRun` (`a58f6e81`), a run keeps the editor's own files only where the
workspace holds them (`a889f7cd`), Run File keeps a module's inline tests under `<file>#` (`7088478a`), and a module
with inline tests is still its feature's code (`72c3e7cf`).

One person is one name in the editor, a terminal and CI: util's `userSlug` names GitHub's noreply address, which the
editor records for whoever signed in, by its login (lib `7876941`). util no longer has `lastRunReachPath` (lib `0354886`).

### 2. Packages under Run File

A module that imports a package runs under Run File (D-7, F-48): a package from Pages or of this repository is in the
workspace's `node_modules`, one from npm is fetched when a run first requires it, and one of this repository runs in
tsval as the program's own code. silo's `local/` is in the workspace's store again, so a run's worker reads
`.silo/local/versions.json`. What's left of the step is what no run has reached yet:

- **Types from the CDN**: `workbench/ata.ts` (automatic type acquisition) and `node-modules-provider.ts`, for a cloned
  repository's packages; `build/package-types.ts` seeds only the demo's. `packages/site/src/tarballs.ts` served
  tarballs from `/env/`, which goes (*Not in a step*): Pages and npm send CORS headers themselves.
- **almostnode's built-ins**: HEAD's are upstream's shims, filled in where a run hits a gap. `Buffer` is unenv's again,
  as `pre-cut`'s was; `fs` takes what its shim lacks from the disk's own Node API; `assert`'s strict mode compares
  strictly; `os` has `availableParallelism`. `pre-cut`'s were unenv's throughout, with Node's own code from npm where
  there is some (`builtins.ts`, `unenv-resolve.ts`, `npm-util.ts`, `shims/timers.ts`, `shims/util-types.ts`). A run
  there had a global object of its own (`run-global.ts`). ESLint, cspell, the terminal's `node` and previews ran on it.
- **The program's classes as functions.** Its functions are real functions (`closure`, `packages/tsval/src/bindings.ts`),
  but a `Class` is a plain object, and constructing one, or `instanceof` it, is *Not yet implemented*.
- **Run File's reads named.** Reads through the `node:fs` alias skip `callerFs`. Nothing counts them yet: the worker's
  ZenFS isn't observed, only the workbench's (`observeStores`). Due with the architecture view, step 11.

### 3. backlog and silo in the editor: done

Run File runs every module of backlog's and silo's with inline tests, and each passes there except silo's `test.ts`.
Where `git` can't be spawned, backlog's `git.ts` reads the index and makes a test's repository through
isomorphic-git, as silo's `repo.ts` does, so backlog's `load` is async. tsval came as far as their code needed:
dynamic `import()`, `try`, `using` and `for await`, with a stub's throw no `catch` can take. A run's program has its
packages' `process`.

The commands themselves, `backlog check` and `silo test`, wait for a terminal that runs a program with its arguments
(step 7). So does silo's `test.ts`: past its repository, `rootOf` runs `git rev-parse`, and then it spawns `node` to
run the tests it found.

### 4. The debugger

F-47 is rebuilt stub first (D-5), in Run File's worker. Stopped at a breakpoint, the Variables view shows Local and
Module, and an object expands: the worker waits in `Atomics.wait` and answers what the adapter,
`packages/editor/debug.ts`, asks of it (`run/paused.ts`), from what tsval says the statement can see (`Visible`).
Step Over, Into and Out stop where they land, by the calls tsval says a statement is in (`Call`), and the Call Stack
shows those calls; choosing a caller shows what it sees. Pause stops a running program at its next statement. Step Back
returns it to the stop before, as it was there: tsval forks the program at each stop (D-8). It can't yet in an async
call, a function native code called, a `for…of`, or while a task awaits, and says so.

Variables show a value as JavaScript sees it, not by the type the program declared: tagging a value's type is step 6's.

- **The interpreter**: `packages/tsval/` runs a program to its end, its promise jobs, clock and random numbers its own
  (D-4). A debugger needs more of it: forking a run where it can't yet, and timers. So is some of the language:
  `switch`, `for…in`, `var` and generators throw that they're not yet implemented. `pre-cut`'s `vendor/` was its
  conformance inputs (687 test262 cases, 587 TypeScript cases and 59 from ts-evaluator), with `scripts/` to fetch and
  report on them, and `bench/`.
- **Stepping debugger with step back**: `pre-cut`'s `extensions/tsval/` (33 files) ran a file in a debug worker, with
  breakpoints, steps back as well as forward, and a deterministic event loop (Skip Waits). Its debug adapter is
  `debug-adapter.ts` and `debug-protocol.ts`. The editor's side is `extensions/bridge/debug-control.ts`,
  `debug-events.ts` and `debug-toolbar.ts` (the toolbar in a preview's title bar), and `workbench/debug-bridge.ts` and
  `readiness.ts`. *Tool*: `debug_start`, `debug_step`, `debug_state`, `debug_breakpoints`, `debug_list`, `debug_stop`.
- **Explore orderings**: `extensions/tsval/explore.ts` and `worker/explore.ts` run every event-loop schedule of a
  program. *Tool*: `debug_explore`.
- **Run contract for debuggers**: editor-api's `runtime.ts` (939 lines), `runtime-vfs.ts`, `values.ts`, `index.ts`,
  `debugger.ts`, `recorded.ts` and `effects.ts`: a run's live values, coverage and stops, and what another interpreter
  plugs into Run. The bridge exported this workspace runtime to other extensions, through `extensions/bridge/hub.ts`.
- **A run's DevTools endpoint**: `extensions/tsval/worker/devtools.ts`.

### 5. BABLR: done

Evidence, notes and annotations are kept on spans, not lines, so an edit keeps what the code around it saw. BABLR makes
those spans' ids: a hash of a node's type and its text, whitespace and comments left out. `bablr-language-ts` is back
(F-49), imported directly by the BABLR worker, `packages/editor/bablr/worker.ts`, as the editor imports tsval; the
`@brianjenkins94/bablr` bundle isn't. BABLR: Check Which Files Parse and the agent tool `code_parses` use it, and the
worker keeps each parse in IndexedDB, so a text is parsed once. Five features wait on it: evidence (F-46), notes and
annotations (step 11), the ≈ badge on a formatting-only change and `git_open`'s stripped form (step 11).

BABLR's worker parses with bablr-language-ts's copy of `@bablr/record`, its validation left out (D-9): 20 ms a line
in Node, to 26 with the package as published.

### 6. Evidence

What runs observed, kept per person and environment in `.silo/evidence/<user>/<env>/<file>.jsonl` (D-6), committed as
stable lines: what was seen, not how often, so a run that behaves as the last changes nothing in git. util's
`silo/evidence` still has the five kinds (`reached`, `value`, `branch`, `purity`, `time`) and the claims a line earns
past 30 runs and 100 tries.

- **`reached` first: done.** A run's lines are kept as the statements BABLR's parse gives, each naming the tests and
  ways in whose latest run reached it, and backlog counts those statements (D-10). `.silo/reach/` is gone.
- **Then values and branches, from tsval: done.** tsval observes the value sites and branches of what Run File runs,
  and the editor keeps them in the run's evidence, on the spans pickAnchor picks (D-11). A value's type tags go in git
  (a primitive's type, `function`, `array`, a class's name; at most 8 a site); the values themselves stay in
  `.silo/local/samples/`. The instrumenter observes none until a preview page needs them (F-41 `preview`).
- **Which sites: declarations and assignments too.** Over the repository's 302 code files they're 6,739 sites on top
  of `pre-cut`'s 11,146 (D-11). A site is its whole construct, not its name, so its span's id isn't one a repeated name
  shares.
- **Purity, from tsval: done.** Each function's calls, and how many were impure: a write to what was there before the
  call began, the console, the clock or random numbers, or a call into a package's code (D-12).
- **Time comes with step 8's preview CPU profiles.** tsval doesn't time what it runs: its steps would time tsval
  (D-12).
- **Seen beside the code: done.** Insights is back (F-50), a built-in extension that reads this machine's evidence and
  everyone's committed lines through editor-api's evidence store, and finds each span in the document as it is now
  through BABLR. On hover, what went through a value site (how many values, how often nullish, their kinds, a few of
  them) and a branch's arms. In purple, with a quick fix, a `?.` never nullish, a `??`, `&&` or `||` whose right
  side never ran, a branch never taken or code never run, once `silo.evidence.minRuns` runs and `silo.evidence.minSeen`
  tries say so; someone else's committed lines only when claimed. In Problems, what runs did that they hadn't by the
  last commit. Its time lens waits for step 8's profiles.

What comes back with it:

- **Evidence from runs**: editor-api's `cpuprofile.ts`, `lifecycle.ts` and `documents.ts`; `workbench/evidence.ts` and
  `profile-times.ts`; and `shell/own-evidence.ts`. HEAD's `build/coverage.ts` counts which statements ran, but not its
  `full` level, which kept values too, through `previews/editor-evidence.ts`.
- **What each browser suite's test ran**: the browser suites recorded which statements of which files each test ran
  (`build/reach-record.ts`). HEAD keeps it for a spec run in the editor, in its person's evidence (D-10).
- **Performance monitor**: `extensions/insights/monitor.ts` and `workbench/run-cost.ts`.

### 7. The terminal, tasks and programs

After this, `node <file>` in the editor's terminal is a run like Run File's, and `backlog check` and `silo test` run
there (step 3): silo's runner spawns `node`, and its `rootOf` still spawns `git rev-parse`.

- **The terminal: back.** The terminal panel opens just-bash over the workspace (F-51), with shell integration and the
  commands `pre-cut` had except `vite`, which comes with the dev server (step 8). `node <file>` runs the file in Run
  File's worker (D-13, F-52), with its arguments, what it and its packages write, Ctrl-C to stop it, and its exit code
  as Node's. It runs in the terminal's directory, with what `--import` names run first (`tsx` has nothing to do: tsval
  runs TypeScript itself), and what's typed while it runs is its stdin, which Ctrl-D ends. `node -e` and `node -p` run
  their code. `ps` and `kill` list and stop what's running. At the root, `node packages/backlog/cli/index.ts check`
  prints its findings in 3 seconds. The prompt returns once the run is kept: 50 seconds the first time,
  when BABLR parses the 2,374 lines it reached (about 20 ms a line, in the browser as in Node), and 0.2 seconds after,
  when each file's parse is kept by its blob. *Tool*: `terminal_output`.
- **`node --test`: back.** Each test file runs with `node:test` as the spec runner has it (`spec/node-test.js`, loaded in
  almostnode), each test's outcome is kept with the run under `<file>#<titles>`, what each test ran is its own way in,
  under its titles, as a spec's tests' are, and it exits 1 if one failed (F-52). A program's timers are tsval's (F-44).
- **Package scripts as tasks: back.** Terminal: Run Task and the shell's Run menu list each package.json's scripts, and
  one picked runs `npm run <name>` in a terminal of its own (F-53).
- **What's running, in the status bar: back.** A program started from the terminal, a task or Run File's run is listed
  in `workbench/running.ts` (`pre-cut`'s `workbench/runs.ts`, a name HEAD's kept runs have). The status bar's Running
  entry says how many are running or how the last ended, and opens the list, where each running one stops and each
  ended one says how (F-52). A server a program starts opens a preview (step 8). *Tool*: `runs_list`, `runs_stop`;
  the family's `runs_affected`, `runs_history`, `runs_tests` and `runs_notice` come back with tests.
- **Specs as programs: back for `@playwright/test`.** A test file that imports it runs from the terminal, Run File
  or the debugger with Playwright's test API and a page per test in a preview window, as Run Spec gives a spec (F-52,
  `spec/playwright-host.ts`). A program has Node's `crypto`. The in-editor specs import `./editor.mjs`, which Run
  Spec supplies as it serves a spec, so they don't run as programs yet. `pre-cut`'s `extensions/tsval/playwright.js`
  and `vite.js` were `playwright` and `vite` as a program has them; nothing run in the editor imports either yet.

### 8. Previews and the dev server

It follows the terminal because that's where a dev server starts: the terminal's `vite`, a package's dev task, or a
program that listens on a port (step 7). A page's modules are counted at `coverage`, as every run's code is: `full`'s
values are what the Margin shows, and come with it (step 9).

- **In-browser dev server: back.** The terminal's `vite` serves its folder from almostnode's Vite dev server, in the
  workbench, reading the disk as Run File's packages do, and its preview window opens on it. A save updates the page
  (HMR), and Ctrl-C closes it (F-54, `workbench/dev-server.ts`). `pre-cut` ran it in `workers/node-worker.ts`, with
  `shared/workspace-runtime.ts` and `zenfs-vfs.ts` giving it the workspace's files, which HEAD's disk does.
- **A page's bare imports: back, from the registry.** Each dependency the served folder's package.json declares is in
  its page's import map, from esm.sh at its pinned version (F-54, `workbench/page-imports.ts`, from `pre-cut`'s almostnode
  `frameworks/packages.ts`). That file also served a tarball dependency's files itself, which isn't back.
- **Evidence from previews: back, as coverage.** Each TypeScript or JSX module the dev server serves counts its
  statements as the editor's own build's do (`shared/evidence-runtime.ts`), and what the page ran is kept as a run when
  the server stops (F-54). `pre-cut`'s `previews/` (`page-evidence.ts`, `editor-evidence.ts`, `page-script.ts`) had a
  page runtime of its own, for values too. A page's plain `.js` isn't compiled, so isn't counted yet.
- **The preview window's controls**: `pre-cut`'s `shell/preview-windows.tsx` had debug, pause, run, profile and
  DevTools buttons, and what they open. HEAD's has DevTools and Profile; the debug buttons come with the debug session.
- **Preview DevTools: back.** A preview window's DevTools button docks Chii's DevTools under its page, answered by
  chobitsu in the page (F-55, `shell/preview-devtools.ts`). *Tool*: `previews_cdp`.
- **Preview CPU profiles: back.** A preview window's Profile button samples its page for 5 seconds, and each function
  of the workspace's it sampled keeps its time with the dev server's run, folded by `foldTimes` (D-12, F-56,
  `shell/preview-profile.ts`, `workbench/profile-times.ts`). *Tool*: `previews_profile`.
- **Preview's dev server as a debug session: back.** A running preview's dev server is a session in Run and Debug,
  with Restart and Stop on the debug toolbar, and its output in the Debug Console (F-54, `workbench/preview-session.ts`).
  The window's own debug buttons follow `debug.state`, which step 4's `extensions/bridge/debug-control.ts` publishes.
  Breakpoints in a page's code are step 9's: what they record is `full`'s values, shown in the Margin.

### 9. The Margin and capabilities

The runtime column beside the code, and silo's gate in the editor: calls that reach the network, files, commands, the
environment or `eval`, found in the code and decided at the call. A decision stops the run in the debugger (step 4) and
asks in the Margin.

- **The Margin: back for a debug session's values.** `extensions/margin/` shows a run's values on the lines that made
  them, a column per turn of a loop, in the workbench's pane (`workbench/pane-views.ts`). They come as the run
  contract's `values` events, back in editor-api's `index.ts`, which the debugger sends from what tsval tells of each
  value (D-14, F-57). Every run is a debug session, Run File's and the terminal's too, each keeping its output where it
  was (D-15, `run/session.ts`).
  Coverage in the gutter (`coverage.ts`) is back but nothing sends `coverage` yet. A value mocked there (`mock.ts`) and
  a rule placed in the code (`placed.ts`) come with the capabilities below. *Tool*: `margin_state`.
- **Answer a call where it stops: back for files.** A program's call that writes a file, which nothing has decided yet,
  stops the run inside the call, on its line, and the Margin asks: allow, skip or deny, for this call, this run or
  always, an always kept in `.silo/policy/<user>.json` (D-16, F-58). The worker wraps the `fs` the program imports
  (`capabilities/gate.ts`), and the Margin's answer is `editor.capability.decide` (`capabilities/decide.ts`, `pre-cut`'s
  `extensions/bridge/capability-stops.ts`), which sends the session the run contract's `decide`. A package's calls, the
  network and commands aren't gated yet (F-58's questions). Give… and Rule… at the stop come with the mocks and the rule
  editor below.
- **Past runs, as balls: back.** Each run of a file is kept on this machine, the last 8, runs alike folded into one
  (`.silo/local/traces/`, `extensions/margin/runs.ts`). Picking one at the top of the Margin shows its values and how it
  ended: crashed on the statement it threw from, or stopped where it was last seen, from the run contract's `ended`
  event, which the debugger sends (F-57). Stop is the debug protocol's `terminate`, so the session tells it before VS
  Code disconnects it, and a run's values go soon after they're made, so a stopped run has told them.
- **Live runs after an edit: back on save.** The program you're editing runs again each time you save it, a debug
  session started without debugging and without its toolbar, whose values show in the Margin, kept as a run titled Live
  (F-59, `run/live.ts`, from `pre-cut`'s `extensions/tsval/live-run.ts`). It asks nothing: a read the policy allows is
  made and every other call skipped (D-17). Not back: running again on an interval while the file differs from its
  last run, the `run.liveRuns` settings, and a pin (`extensions/margin/pin.ts`), which gives a skipped call what it
  returned when it last ran for real.
- **Breakpoints in a page's code: back for recording.** A breakpoint in a preview page's code records what was in
  scope each time its line ran, `this`, and the event the page was handling, the last 20 times. The Margin shows it, a
  column per time, from the preview's debug session (F-60, `workbench/page-stops.ts`, from `pre-cut`'s
  `workbench/recorded-stops.ts` and `previews/page-evidence.ts`). The page's runtime keeps the hits
  (`shared/evidence-runtime.ts`), and a breakpoint set or removed compiles its file again and reloads the page. Not
  back: the lightbulb on the line, or Step a Recorded Stop, which runs a recorded call again in the debugger, stopped
  there, on what it read in the page. It needs a page's modules counted at `full`, not `coverage`, and step 4's
  replay: `extensions/tsval/replay-run.ts` and editor-api's `recorded.ts`.
- **Capability findings in the code: back, before a run.** Each call that reaches files, the network, a command or the
  environment shows in the code and in Problems, with what it reaches when the code says so, and how a run decides it
  by the gate's policy, a call the gate doesn't stop at yet saying so (F-61). TypeScript's server finds them through a
  plugin (`extensions/capabilities/ts-plugin.js`) over `engine.ts`, `reach.ts` and `typed.ts`, which silo dropped as
  unused and came back here, with their one user; `build/capabilities.ts` serves it beside the extension. Not back: what
  a call reaches when the code doesn't say, which a background run in tsval found (the canary, F-61's question).
- **Dependency baseline: back.** What each dependency's own code can do is kept in `.silo/baseline.json`, read from its
  tarball in a worker (`extensions/capabilities/packages-worker.ts`) and synced by `baseline.ts`, with the code's use of
  each from TypeScript's server; what grew is warned where it's listed or imported, until the policy decides it
  (`growth.ts`, F-62). Not back: a package's slices, so the code's use joins to the whole package (F-62's question), and
  `exceptions.ts`, which marks the kept effects a run decided outside the policy: runs keep them now (F-64), but nothing
  shows them yet.
- **Rules: back, made at a call.** A finding's lightbulb allows, skips or denies what the call reaches, always, or
  makes a rule that covers the folder it's in or every call of its kind, in your own policy file; the finding says which
  rule decides it, and whose, and each rule's sentence shows above it in its file (F-63, `extensions/capabilities/`'s
  `decisions.ts`, `rule-picker.ts` and `rules.ts`). The policy and the gate came back with the gate (F-58), in the
  workbench's `capabilities/`: editor-api's `policy.ts` and `gate.ts` drove old tsval, and `gated-eval.ts` and
  `build/silo-enforce.d.ts` its eval and silo's enforce, which nothing runs now. Not back: a rule that gives a call's
  result instead of making it (the picker's Give a value…), which the gate doesn't do yet; a rule placed in the code
  (`extensions/bridge/placed-rules.ts`), which sets a variable at a stop, for the debugger's stops; and almostnode's
  `shims/fs-capabilities.ts`, the gate's table for almostnode's `fs`, which comes with a package's calls (F-58's
  packages).
- **Real effects, decided per call: back for a program's files.** A call stops the run and asks, and is answered
  allow, skip or deny, for this call, the run or always, or by a rule made there with the lightbulb's picker (F-58,
  F-63): the workbench's `capabilities/decide.ts`, which took over `pre-cut`'s `extensions/bridge/capability-stops.ts`
  and `capabilities/decide.ts`. Not back: a result given in the call's place (Give a value…), which the run can't do
  yet; and *Tool* `debug_decide`, with the debugger's tools (step 4).
- **Capabilities confirmed by runs: back.** Each run keeps what its gated calls did in its record (util's `effects`,
  counted by `capabilities/gate.ts`), and an allow rule that 5 runs kept since it was added never used says so on the
  rule, with what could still make the call and a quick fix that takes it out (F-64, `workbench/capability-confirm.ts`).
  It reads every kept run, not `pre-cut`'s test history, which comes with step 10.
- **Capability prompts for previews: back.** A preview's page that reaches another site, a fetch, an XHR or a socket, is
  decided by your policy, and where it hasn't decided, the preview's window asks: Allow or Deny until its server stops,
  or always, a rule for that site in your policy (F-65). The workbench answers the service worker
  (`workbench/preview-gate.ts`, which took over `pre-cut`'s `extensions/bridge/preview-gate.ts` and coalesces a site's
  waiting calls itself) and the window shows the question (`shell/preview-ask.tsx`). Not back: a preview's calls kept
  in its run's effects (F-64), and what an allowed call returned, recorded and given back when nobody's watching, which
  comes with a result given in a call's place; nobody watching is a refusal until then.
- **Scripts over the workspace: back.** An agent's script runs as Run File runs one, in its worker under the gate and
  the policy, kept as a run (F-66): Run File takes a file by its path, and *Tool* `script_run` asks the same run
  (`run.file`, `run/index.ts`). It gets back what the program printed and its exit, or, at a call your policy hasn't
  decided, that it's asking in the Margin, and the run waits there for you. `pre-cut`'s `workbench/script-run.ts`
  doesn't come back: it was an eval of its own in old tsval, over a read-only workspace.

### 10. History, the ledger and tests

The test strategy is decided here, and the 357 test files come back only as tests that fail when their feature's `why`
stops being true. The 32 records whose `untested` reason points at the first plan point here instead.

- **What a way in reaches: back.** TypeScript's server reads the program as you edit, through `extensions/history/`'s
  plugin, and a way in's reach names the feature whose record claims it or owns where it's registered, what only it
  reaches, and what names it (F-67). History: What a Way In Reaches… and the lightbulb on a registration ask, and
  *Tool* `code_reach` asks the same (`workbench/code-reach.ts`). The plugin answers Insights' hover with a value's
  declared type too. The feature ledger doesn't come back: backlog's records and `backlog check` replaced it, so
  `ledger.ts`, `ledger-checks.ts` and `workbench/ledger.ts` stay at `pre-cut`. What Nothing Ran… is back too
  (`unrun.ts`): what a test ran comes from everyone's kept evidence, where each statement keeps which tests and ways in
  reached it, not `pre-cut`'s record of the last test run's reach. Not back yet: what each edit changed and whether runs
  used it (the History output's log, `runs-say.ts`); and vouches (`vouches.ts`), with the tests below.
- **Features and Work: back, on backlog's records.** Backlog: Show Features lists each feature's state, what it's
  under and needs, and its tests, and its Run runs them as Run File does; Backlog: Show Work shows what `backlog check`
  prints as work (F-68). Both are read by backlog itself in the workbench (`workbench/backlog.tsx`), and *Tool*
  `work_list` asks what Work shows. `pre-cut`'s views read the ledger and stay there with their stylesheets: what they
  showed of test runs (history, reach, coverage, CI, effects, agents' tool use) comes back with the tests a change needs,
  below, if it's wanted.
- **What's been decided about it: back, on backlog's records.** Backlog: What's Been Decided About… shows the
  features whose records own a file, claim a way in or name it, removed ones from the archive, the decisions about them
  or naming it, and the docs' lines naming it (`workbench/decisions.ts`, F-69). *Tool*: `decisions_for`. A file's notes,
  which `pre-cut` showed too, come back with the notes.
- **Tests a change needs: picking and running are back.** Backlog: Show Features shows, above the features, the tests
  the change since the last commit needs and why each changed file picked them, and runs the stale ones as Run File
  does (`workbench/tests-needed.ts`, F-70). A test's reach is where the spans its latest run reached are in the file now
  or in its last commit, read from kept evidence, so `test-runs.ts`'s reach and run records don't come back, and nor does
  `build/reach-record.ts`, which read the ledger. *Tool*: `runs_affected`, `runs_tests`. Not back: a test's history over
  the kept runs (streaks, typical time, slower, contention, coverage: `runs_history`), What This File's Tests Notice
  Broken (`test-notice.ts`, `runs_notice`) and `build/selection-replay.ts`.
- **The test suites**: `packages/editor/test/` (173 files, the editor's harnesses and specs), the terminal's command
  tests (7), and the packages' suites: tsval (44), api (34), bablr-language-ts (31), observability (17), editor-api
  (16), almostnode (13), debug-mcp (10), playwright (5), hub (4), site (2) and theme (1). Of the editor's specs,
  `in-editor/log`, `messages` and `reload` are back, and `in-editor/workbench.spec.mjs`'s colour theme and CDN tests are
  back as specs of their own.

  They come back by record, not by file. The rules are CLAUDE.md's *How we build*; this is how they're applied:
  - **One record at a time, in the order of its needs:** a record whose needs have their tests goes next, so a failing
    test points at its own feature. Hub (F-7) first: nothing it needs.
  - **A record's `why` is read first, then `pre-cut`'s tests of the code it owns.** A test comes back when it fails as a
    sentence of the `why` stops being true, rewritten as needed; one that pins down how the code works doesn't. A
    sentence no test holds gets one written, happy path first.
  - **Where a test lives follows where its code runs:** code that runs in Node is tested inline, under `isEntry`, and
    kept by its package's `silo test`, which CI runs. What only the editor shows (a view, a panel, a window) is an
    in-editor spec, `packages/editor/test/in-editor/<name>.spec.mjs`, run by Run Spec, whose kept runs count wherever
    they ran.
  - **What's left untested says why:** code that only wires tested functions together keeps an `untested` reason
    naming what tests the parts, and what was checked by hand, as F-66's and F-68's do. "No tests until the test
    strategy is decided" goes from every record.
  - **One commit per record**, with its tests kept by `silo test` (or Run Spec) in it, so backlog counts them.
- **The benches**: `packages/editor/bench/running.ts` and tsval's `bench/compile-ceiling.ts`.

### 11. The rest of the workbench

- **Git and changes**:
  - **A change's problems**: `extensions/change-problems/`, `workbench/code-problems.ts` and
    `shell/change-problems.tsx`. TypeScript and ESLint problems a change made and fixed, against HEAD, counted on each
    row of the changes panel, which lacks them today. *Tool*: `code_problems`.
  - **Your edits since the last commit**: `workbench/edit-history.ts` (`history.chunks`), the edits under each file in
    the changes panel.
  - **Unpushed work kept across loads**: `workbench/unpushed-work.ts` and `unpushed.ts` (`git.unpushed`). Loading a repo
    keeps what wasn't pushed and restores it. Its wiring is cut from HEAD's `workbench/project.ts`.
  - **Formatting-only changes marked**: `extensions/cosmetic/`. A changed file whose change is whitespace or comments
    only gets a ≈ badge. It needs span ids (step 5).
  - **Source Control for git**: `extensions/source-control/` is VS Code's Source Control view over the editor's git.
  - **A commit beside the work**: `workbench/git-refs.ts` opens a branch, tag or commit read-only at `.refs/<name>/`.
    Its stripped form needs span ids (step 5). *Tool*: `git_open`.
  - **Checkpoints**: `workbench/checkpoints.ts` (Save Checkpoint, Restore Checkpoint). *Tool*: `workspace_checkpoint`,
    `workspace_restore`.
  - **How a commit did in CI**: `workbench/ci-status.ts`, `ci-outcomes.ts` and `shell/ci.ts`. *Tool*: `ci_status`.
- **Notes and annotations**, after step 5:
  - **Notes on code**: `extensions/notes/`. A note sits beside its code in the Margin and follows it through edits,
    moves and reformats. A note whose code went waits in Problems. editor-api's `anchors.ts` keeps them placed.
    *Tool*: `notes_add`.
  - **Annotations that stay on their code**: editor-api's `annotations.ts` and `extensions/bridge/annotations.ts`
    (Switch Between Beside the Code and Annotations).
- **Language services**:
  - **ESLint**: `extensions/eslint/` is the web version of the ESLint extension. It runs real ESLint in a worker, with
    fix-all on save. `build/eslint-toolchain.ts` and `eslint-toolchain-trace.mjs` build it.
  - **Spell check**: `extensions/cspell/` runs the real cspell engine as a language server under almostnode.
  - **Type queries**: `extensions/type-queries/`. A `// ^?` comment shows the type above it, as in the TypeScript
    Playground.
  - **Refactoring for agents**: `workbench/code-refactor.ts` (`code.references`, `code.rename`, `code.move`). *Tool*:
    `code_references`, `code_rename`, `code_move`.
- **The workbench and shell**:
  - **Pane beside every editor**: `workbench/pane-views.ts`, `pane-native.ts` and editor-api's `pane.ts`.
  - **Agent view of the editor**: `workbench/editor-state.ts` (`editor.state`, `problems.list`, `notifications.list`,
    Trace a VS Code Component). *Tool*: `editor_state`, `editor_problems`, `editor_notifications`, `editor_trace`.
  - **Links to files and lines**: `workbench/file-links.ts` and `shared/file-link.ts` (Copy Link to Selection).
  - **Playground links**: `shared/playground-link.ts` and `shell/playground.tsx` share a workspace as a link.
  - **Reset**: `shell/reset-popover.tsx`.
  - **Error reports**: `shell/error-notice.tsx` and `reporting.ts` send the editor's errors to the API.
  - **The starter workspace**: `demo/` (10 files), the app a new workspace opens with.
  - **Architecture store**: `workbench/architecture-store.ts`.
  - **Build leftovers**: `packages/editor/build/stale-entries.ts` and `wa-jsx.d.ts`.
- **The theme**: six Web Awesome components only missing code uses (button-group, card, option, progress-bar, select,
  tag), each back with the first code that uses it; and `src/index.js` and `scripts/web-awesome.mjs`, which derives
  `src/web-awesome.ts` and each component's `custom-elements.json` from Web Awesome. Its test, `test/web-awesome.mjs`,
  fails when they're out of date.

### 12. Releasing

- **Release workflows**: `.github/workflows/cd.yml` deploys after `ci` passes on main. `production.yml` promotes the
  API, editor, admin app and apex to Cloudflare. HEAD keeps `ci.yml`, changed from `pre-cut`'s, and `silo.yml`.
- **The admin app**: `packages/admin/` (23 files) at admin.unusuallygood.dev. It has users, sign-ins and their
  timelines, the audit log, errors, mail, the kill switch and switches, the queue, traffic and cost, unusual sign-ins
  and the architecture. Its styles are `theme/styles/admin.ts`. The account page's `table` class waits on them (a
  `TODO:` in `eslint.config.js`).
- **unusuallygood.dev's gate**: `packages/site/` is the apex's Worker. It sends a browser on to the editor, and asks
  anything else for $0.01 over x402.
- **editor-contrib**: `contrib/` (15 files) is a starting point for plugging an interpreter and a code renderer into the
  editor, as a VS Code web extension. It needs the run contract (step 4). `contrib.yml` carries it to editor-contrib.
- **Architecture suites and performance budgets**: `architecture.yml` runs browser suites that tour the real editor
  (runs, previews, capabilities, sessions) and record what each test reached, for CI's evidence. They hold boot time,
  hover latency, a large repo's load and memory to budgets (`packages/editor/test/performance.mjs` and
  `performance-budgets.json`).
- **`.mcp.json`** started debug-mcp for an agent session in this repository. It isn't on CLAUDE.md's list of what the
  top level holds.

## Not in a step

Smaller things that were asked for or found along the way, each done when something reaches it:

- **Ways in beyond commands.** F-43 keeps what a command ran. Views, hub requests and buttons are ways in too, and
  aren't counted yet.
- **`/env/` and `<base>` go.** `packages/editor/index.html` and `build/static-host.ts` still carry them.
- **One counting rule, held by a test.** D-2 says tsval and the instrumenter count a statement the same way
  (`packages/tsval/src/machine.ts`'s `counted`, `almostnode/frameworks/instrument.ts`), but only care keeps them so.
- **Type-checking the repository.** `tsc --noEmit` reports 636 errors, many in build output it shouldn't read
  (`docs/`, `components/monaco-vscode-api/dist/`), and nothing in CI runs it.
- **This file's place.** CLAUDE.md's *Layout* lists what the top level holds, and `PLAN.md` isn't on it.

## Decisions due

Each lives where the project keeps it; this only says when it's due.

| Decision | Where | Due at |
| --- | --- | --- |
| Instrument preview pages, and at which level | F-41 `preview` | step 8 |
| Tell realms apart by the editor they're in | F-43 `other-editors` | step 8 |
| Where a waiting commit is pushed | F-35 `push-later` | when a run hits it |
| Let `untested` count as built, or keep this order | backlog | before the order here stops helping |
| The test strategy | not tracked yet: a record of its own | step 10 |

## Not in this plan

The review of HEAD (57 design risks and about 14,000 lines that can go) is the later pass, taken a feature at a time as
each is next touched.
