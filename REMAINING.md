# Remaining

What the editor at `pre-cut` (`a983b615`, checked out as `../editor-reference`) does that HEAD (`d8475d90`) doesn't,
read from the code. 2,106 of the reference's 2,490 files aren't in HEAD. 409 of them are code outside tests, vendored
inputs and records, six of those the packages' `tsconfig.json`s that HEAD leaves to the root's. The rest are tsval's
vendored test inputs (1,333), the test suites (357) and records (7).

Each feature below says what it does and where its code is. A path ending in `/` is a whole folder. *Tool* names an
agent tool (`app/tools/<family>/tools.ts`) that comes back with it.

## The stepping debugger

The editor runs a program in tsval, a stepped TypeScript-AST interpreter. HEAD's Run File (`packages/editor/run/`)
runs the open file to its end, in the workbench. The reference ran it in a worker, under a debugger.

- **The interpreter**: `packages/tsval/` is a stack machine over TypeScript's own AST, and its `run` steps a program to its
  end, waiting where it awaits, its promise jobs, clock and random numbers its own (D-4). What a debugger needs of it
  is left: pausing, resuming and forking a run, and timers. So is some of the language: `try`, `switch`, `for…in`, `var` and generators throw that
  they're not yet implemented. The reference's `vendor/` was its conformance inputs: 687 test262 cases, 587 TypeScript cases and 59
  from ts-evaluator, with `scripts/` to fetch and report on them, and `bench/`.
- **Stepping debugger with step back**: HEAD's F5 runs the open file under the debugger (F-47,
  `packages/editor/debug.ts`), in Run File's worker, with its log in the Debug Console, Stop, and breakpoints that stop it until Continue; the rest of its requests
  are stubs, rebuilt as a run reaches them (D-5). The reference's `extensions/tsval/` (33 files) runs a file in a debug worker. It has
  breakpoints, steps back as well as forward, and a deterministic event loop (Skip Waits). Its debug adapter is
  `debug-adapter.ts` and `debug-protocol.ts`. The editor's side is `extensions/bridge/debug-control.ts`,
  `debug-events.ts` and `debug-toolbar.ts` (the toolbar in a preview's title bar), and `workbench/debug-bridge.ts` and
  `readiness.ts`. *Tool*: `debug_start`, `debug_step`, `debug_state`, `debug_breakpoints`, `debug_list`, `debug_stop`.
- **Explore orderings**: `extensions/tsval/explore.ts` and `worker/explore.ts` run every event-loop schedule of a
  program. *Tool*: `debug_explore`.
- **Run contract for debuggers**: editor-api's `runtime.ts` (939 lines), `runtime-vfs.ts`, `values.ts`, `index.ts`,
  `debugger.ts`, `recorded.ts` and `effects.ts`. A run's live values, coverage and stops, and what another
  interpreter plugs into Run.
- **Breakpoints in a page's code**: a breakpoint in a preview page's code records what was in scope each time its line
  ran, and the event the page was handling. The Margin shows it, a column per time. The lightbulb on the line, or Step
  a Recorded Stop, runs a recorded call again in the debugger, stopped there, on what it read in the page. The code
  is `workbench/recorded-stops.ts`, `extensions/tsval/replay-run.ts` and editor-api's `recorded.ts`.
- **Terminal node runs in the debugger**: typing `node <file>` in the terminal starts a debug session that prints and
  reads input in that terminal, and Ctrl-C stops it. The code is `extensions/tsval/worker/process.ts`,
  `extensions/bridge/debug-events.ts` and `workbench/node-runner.ts`.
- **Live runs after an edit**: `extensions/tsval/live-run.ts` and `extensions/margin/pin.ts`.
- **Tests run in the debugger**: `extensions/tsval/node-test.js`, `playwright-test.js`, `playwright.js` and `vite.js`
  are `node:test`, `@playwright/test`, `playwright` and `vite` as a program run in the editor has them.
  `node-test.js` and `playwright-test.js` are in HEAD's `spec/`, for the spec runner, which runs a spec without the
  debugger.
- **A run's DevTools endpoint**: `extensions/tsval/worker/devtools.ts`.

## The Margin

`extensions/margin/` is the runtime column beside the code. It shows a run's values on the lines that made them, one
column per turn of a loop, and coverage in the gutter (`coverage.ts`). A value can be mocked there (`mock.ts`), and a
rule placed in the code (`placed.ts`). *Tool*: `margin_state`.

- **Answer a call where it stops**: when a run reaches a call that touches files, the network or commands, and
  nothing has decided it yet, the run stops on that line and asks in the Margin: allow, skip or deny, for this call,
  this run or always.
- **Past runs, as balls**: each run of a file is kept on this machine. Picking one at the top of the Margin shows its
  values and how it ended (`runs.ts`, Margin: Pick Run).

## Capabilities

Calls that reach the network, files, commands, the environment or `eval`, found in the code and decided per call.

- **Capability findings in the code**: `extensions/capabilities/` (13 files) is a tsserver plugin (`ts-plugin.js`,
  `engine.ts`). It shows each call in the code and in Problems, with what it reaches. `build/capabilities.ts` builds
  it.
- **Dependency baseline and exceptions**: `extensions/capabilities/baseline.ts`, `exceptions.ts`, `growth.ts` and
  `packages-worker.ts`.
- **Policy, rules and the gate**: editor-api's `policy.ts`, `rules.ts`, `gate.ts` and `gated-eval.ts`. There's a rule
  editor (`extensions/capabilities/rule-picker.ts`), and rules can be placed in the code
  (`extensions/bridge/placed-rules.ts`). almostnode's `shims/fs-capabilities.ts` is the table of which `fs` methods
  read and which write, shared by the gate and the findings.
- **Real effects, decided per call**: `extensions/bridge/capability-stops.ts`, `capabilities/decide.ts` and
  `capabilities/coalesce.ts`. A call stops the run and asks. *Tool*: `debug_decide`.
- **Capabilities confirmed by runs**: `workbench/capability-confirm.ts`.
- **Capability prompts for previews**: `extensions/bridge/preview-gate.ts` and `shell/preview-ask.tsx`.
- **Scripts over the workspace**: `workbench/script-run.ts` runs a script under the gate. *Tool*: `script_run`.

## Runtime evidence and insights

What a program did when it ran, kept in git and shown where the code is. Its record is F-46: it comes back with the
plan's BABLR step, and which of tsval and the instrumenter supplies it is its open question.

- **What went through this code, on hover**: `extensions/insights/` (8 files) shows values seen across runs, how
  often nullish, their kinds, and times.
- **What could go, in purple**: code the runs show was never needed is marked in purple where it is. That's a `?.`
  that never met an empty value, a `??`, `&&` or `||` whose right side never ran, a branch never taken, or code never
  run. The more tries say so, the stronger the mark, with how rare it could still be and a quick fix to remove it.
  Someone else's committed evidence only counts past 30 runs and 100 tries (`silo.evidence.minRuns`,
  `silo.evidence.minSeen`). The code is `extensions/insights/fixes.ts` and `suggestions.ts`.
- **What runs did since the last commit**: Problems says what runs did since the last commit that they hadn't by it,
  on the code they did it in: a statement that runs now, a value nullish now or of a new type, an arm taken now, a
  function impure in a new way. It compares HEAD's committed evidence with the working tree's
  (`extensions/insights/changes.ts`).
- **Evidence from runs and previews**: editor-api's `evidence.ts`, `cpuprofile.ts`, `lifecycle.ts` and `documents.ts`;
  `workbench/evidence.ts` and `profile-times.ts`; `previews/` (`page-evidence.ts`, `editor-evidence.ts`,
  `page-script.ts`); and `shell/own-evidence.ts`. HEAD's `build/coverage.ts` counts which statements ran, but not its
  `full` level, which kept values too, through `previews/editor-evidence.ts`.
- **What each browser suite's test ran**: the browser suites recorded which statements of which files each test ran
  (`build/reach-record.ts`). HEAD keeps it for a spec run in the editor, in its person's `.silo/reach/<user>.json`.
- **Performance monitor**: `extensions/insights/monitor.ts` and `workbench/run-cost.ts`.

## History, tests and the feature ledger

- **What your edits change, and whether runs used it**: `extensions/history/` (12 files) is a tsserver plugin that
  reads the program as you type and keeps the feature ledger to it. Its parts are ledger checks in Problems, what a
  way in reaches (`reach.ts`, `workbench/code-reach.ts`), what nothing ran (`unrun.ts`) and vouches (`vouches.ts`).
  `build/history.ts` builds it, and `workbench/ledger.ts` reads the ledger. *Tool*: `code_reach`.
- **Features view**: `workbench/features-view.tsx` shows the features and runs their tests, with
  `theme/styles/features-view.ts`.
- **Work**: `workbench/work-view.tsx` and `work.ts` (Show Work, `silo.work`), with `theme/styles/work-view.ts`.
  *Tool*: `work_list`.
- **What's been decided about this file**: `workbench/decisions.ts`. *Tool*: `decisions_for`.
- **Tests a change needs**: `workbench/test-runs.ts` (797 lines: affected tests, history, standings, reach, coverage,
  run), `test-notice.ts` (What This File's Tests Notice Broken), `shared/test-selection.ts`, `build/reach-record.ts`
  and `selection-replay.ts`. *Tool*: `runs_affected`, `runs_history`, `runs_tests`, `runs_notice`.

## Git and changes, beyond committing and pushing

- **A change's problems**: `extensions/change-problems/`, `workbench/code-problems.ts` and
  `shell/change-problems.tsx`. TypeScript and ESLint problems a change made and fixed, against HEAD, counted on each
  row of the changes panel. *Tool*: `code_problems`.
- **Your edits since the last commit**: `workbench/edit-history.ts` (`history.chunks`), the edits under each file in
  the changes panel.
- **Unpushed work kept across loads**: `workbench/unpushed-work.ts` and `unpushed.ts` (`git.unpushed`). Loading a repo
  keeps what wasn't pushed and restores it. Its wiring is cut from HEAD's `workbench/project.ts`.
- **Formatting-only changes marked**: `extensions/cosmetic/`. A changed file whose change is whitespace or comments only
  gets a ≈ badge, by BABLR's verdict.
- **Source Control for git**: `extensions/source-control/` is VS Code's Source Control view over the editor's git.
- **A commit beside the work**: `workbench/git-refs.ts` opens a branch, tag or commit read-only at `.refs/<name>/`.
  It needs BABLR for its stripped form. *Tool*: `git_open`.
- **Checkpoints**: `workbench/checkpoints.ts` (Save Checkpoint, Restore Checkpoint). *Tool*: `workspace_checkpoint`,
  `workspace_restore`.
- **How a commit did in CI**: `workbench/ci-status.ts`, `ci-outcomes.ts` and `shell/ci.ts`. *Tool*: `ci_status`.

## Notes and annotations

- **Notes on code**: `extensions/notes/`. A note sits beside its code in the Margin and follows it through edits,
  moves and reformats. A note whose code went waits in Problems. editor-api's `anchors.ts` keeps them placed.
  *Tool*: `notes_add`.
- **Annotations that stay on their code**: editor-api's `annotations.ts` and `extensions/bridge/annotations.ts` (Switch
  Between Beside the Code and Annotations).

## Language services

- **ESLint**: `extensions/eslint/` is the web version of the ESLint extension. It runs real ESLint in a worker, with
  fix-all on save. `build/eslint-toolchain.ts` and `eslint-toolchain-trace.mjs` build it.
- **Spell check**: `extensions/cspell/` runs the real cspell engine as a language server under almostnode.
- **Type queries**: `extensions/type-queries/`. A `// ^?` comment shows the type above it, as in the TypeScript
  Playground.
- **BABLR**: `packages/bablr/` and `packages/bablr-language-ts/` parse TypeScript into a lossless CST.
  `workbench/bablr.ts` (Check Which Files Parse) and `workers/bablr-worker.ts`, `bablr-parses.ts` and
  `bablr-fast-freeze.ts` use it. *Tool*: `code_parses`.
- **Refactoring for agents**: `workbench/code-refactor.ts` (`code.references`, `code.rename`, `code.move`). *Tool*:
  `code_references`, `code_rename`, `code_move`.

## The terminal and tasks

- **The workspace terminal**: `workbench/terminal/` (55 files) is a bash-like shell over the workspace's files, with
  shell integration. Its commands are bun, code, deno, docker, git, history, kill, less, make, more, nano, node, npm,
  npx, open, pip, pnpm, ps, python, python3, ssh, sudo, tar, vi, vim, vite and yarn. *Tool*: `terminal_output`.
- **Package scripts as tasks**: `workbench/tasks.ts` (`tasks.list`, `tasks.run`, `tasks.runFile`) and the run picker,
  `shell/run-menu.tsx`.
- **Programs, services and what's running**: a program started from the terminal, a task or Run runs in the debugger,
  with its output streamed back, and a server it starts opens a preview. A status bar entry lists what's running,
  stops each, and says how each ended. `workbench/node-runner.ts` runs Node programs, and `workbench/runs.ts` and
  `shared/runs.ts` keep what's running. *Tool*: `runs_list`, `runs_stop`.

## The in-browser Node runtime and packages

- **almostnode**: `packages/almostnode/` is back, with its runtime, virtual filesystem, server bridge, Vite dev server
  and instrumenter, and Run File loads a program's packages in it. Its built-ins are upstream's shims. The
  reference's were unenv's, with Node's own code from npm where there is some (`builtins.ts`, `unenv-resolve.ts`,
  `npm-util.ts`, `shims/timers.ts`, `shims/util-types.ts` and `utils/buffer.ts`). A run there had a global object of
  its own (`run-global.ts`). ESLint, cspell, the terminal's `node` and previews ran on it.
- **In-browser dev server**: almostnode has one, but nothing in the editor starts it. The reference did in
  `workers/node-worker.ts` (`preview.start`, `virtual.request`) and the terminal's `vite`, with
  `shared/workspace-runtime.ts` and `zenfs-vfs.ts` giving it the workspace's files. almostnode's
  `frameworks/packages.ts` resolved a page's bare imports to esm.sh, or to a tarball it served itself.
- **Packages and types from the CDN**: `workbench/install.ts`, `ata.ts` (automatic type acquisition),
  `node-modules-provider.ts`, `node-modules-prefetch.ts`, `tarballs.ts` and `versions.ts` (a week's cooldown), and
  `extensions/tsval/worker/install.ts`. `packages/site/src/tarballs.ts` serves tarballs.

## Previews, beyond the window

- **Preview DevTools**: `shell/preview-devtools.ts`. *Tool*: `previews_cdp`.
- **Preview CPU profiles**: `shell/preview-profile.ts`. *Tool*: `previews_profile`.
- **Preview's dev server as a debug session**: a running preview's dev server shows in Run and Debug, with Restart and
  Stop on the debug toolbar, and its output goes to the Debug Console (`workbench/preview-session.ts`).
- **The preview window's controls**: the reference's `shell/preview-windows.tsx` had debug, pause, run, profile and
  DevTools buttons, and what they open. HEAD's has none of them.

## The workbench and shell

- **Pane beside every editor**: `workbench/pane-views.ts`, `pane-native.ts` and editor-api's `pane.ts`.
- **Agent view of the editor**: `workbench/editor-state.ts` (`editor.state`, `problems.list`, `notifications.list`,
  Trace a VS Code Component). *Tool*: `editor_state`, `editor_problems`, `editor_notifications`, `editor_trace`.
- **Links to files and lines**: `workbench/file-links.ts` and `shared/file-link.ts` (Copy Link to Selection).
- **Playground links**: `shared/playground-link.ts` and `shell/playground.tsx` share a workspace as a link.
- **Reset**: `shell/reset-popover.tsx`.
- **Error reports**: `shell/error-notice.tsx` and `reporting.ts` send the editor's errors to the API.
- **The starter workspace**: `demo/` (10 files), the app a new workspace opens with.
- **Architecture store**: `workbench/architecture-store.ts`.

## The hosted service

- **The admin app**: `packages/admin/` (23 files) at admin.unusuallygood.dev. It has users, sign-ins and their
  timelines, the audit log, errors, mail, the kill switch and switches, the queue, traffic and cost, unusual sign-ins
  and the architecture. Its styles are `theme/styles/admin.ts`. The account page's `table` class waits on them (a
  `TODO:` in `eslint.config.js`).
- **unusuallygood.dev's gate**: `packages/site/` is the apex's Worker. It sends a browser on to the editor, and asks
  anything else for $0.01 over x402.
- **Release workflows**: `.github/workflows/cd.yml` deploys after `ci` passes on main. `production.yml` promotes the
  API, editor, admin app and apex to Cloudflare. `contrib.yml` carries `contrib/` to editor-contrib.
- **Architecture suites and performance budgets**: `architecture.yml` runs browser suites that tour the real editor
  (runs, previews, capabilities, sessions) and record what each test reached, for CI's evidence. They hold boot time,
  hover latency, a large repo's load and memory to budgets (`packages/editor/test/performance.mjs` and
  `performance-budgets.json`). Of the workflows, HEAD keeps `ci.yml`, changed from the reference's, and `silo.yml`.

## editor-contrib

`contrib/` (15 files) is a starting point for plugging an interpreter and a code renderer into the editor, as a VS
Code web extension. Its workflow publishes it to the editor-contrib repository.

## The theme

Six Web Awesome components only missing code uses (button-group, card, option, progress-bar, select, tag),
`src/index.js`, and `scripts/web-awesome.mjs`, which derives `src/web-awesome.ts` and each component's
`custom-elements.json` from Web Awesome. Its test, `test/web-awesome.mjs`, fails when they're out of date.

## Tests and benches

Waiting on the new test strategy: `packages/editor/test/` (173 files, the editor's harnesses and specs), the
terminal's command tests (7), and the packages' suites: tsval (44), api (34), bablr-language-ts (31), observability
(17), editor-api (16), almostnode (13), debug-mcp (10), playwright (5), hub (4), site (2) and theme (1). Of the
editor's specs, `in-editor/log`, `messages` and `reload` are back, and `in-editor/workbench.spec.mjs`'s colour
theme and CDN tests are back as specs of their own. The benches are `packages/editor/bench/running.ts` and tsval's
`bench/compile-ceiling.ts`.

## Repository

- `.mcp.json` started debug-mcp for an agent session in this repository. It isn't on CLAUDE.md's list of what the top
  level holds.
- `.backlog/features/` F-2 to F-8 recorded backlog's and silo's parts (Load, Check, Command-line, silo install, check
  and test). HEAD records backlog and silo as one feature each, F-1 and F-2, and its F-3 to F-8 are other features.
- `packages/editor/build/stale-entries.ts`, `wa-jsx.d.ts` and `silo-enforce.d.ts`.

## Gaps in what's back

- **Preview windows**: a running dev server opened movable windows onto the app, hot-reloading on every change.
  Nothing in HEAD starts a dev server (almostnode has one, but there's no `workers/node-worker.ts`), so its windows
  open only for specs.
- **The bridge**: it exported the workspace runtime to other extensions. That export, editor-api's `runtime.ts` through
  `extensions/bridge/hub.ts`, isn't in HEAD.
- **The changes panel**: it lists changed files with a diff, discard and a commit box, but without each file's problem
  counts or the edits under it. Both are above, under *Git and changes*.
- **Trimmed files**: outside almostnode and tsval, which aren't the reference's code, 23 files are in both trees but
  shorter in HEAD. The ones that lost the most are `shell/preview-windows.tsx` (242 lines),
  `workbench/workbench-entry.tsx` (206), `build.ts` (195), `shell/git-panel.tsx` (129), `eslint.config.js` (127),
  `extensions/bridge/package.json` (108), `extensions/bridge/extension.ts` (82), `build/coverage.ts` (74) and
  `workbench/project.ts` (60). What they lost is the wiring for the features above, and it returns with them.
