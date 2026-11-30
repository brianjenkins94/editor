# silo

Silo is everything that should exist when trying to build software safely in the 21st century. It does four jobs:

1. **Anticipate.** Static analysis (and deobfuscation) works out what a package might need, and what your own code
   might do: which functions are pure, which tests a change can reach.
2. **Track.** It records what each package needs over time, to protect you from a compromised one.
3. **Remember.** It keeps your policy and a record of your runs (what they reached, what they saw stay pure), to
   understand the coverage and growth of your program over time.
4. **Gate.** It protects you from arbitrary code running on your system by gating potentially dangerous fs, net and
   env access, in the day of AI and data exfiltration.

The product is what it leaves behind: the files in `.silo/`, in git, what ran there attributed to a person and a machine
(*The files are the interface*). The logic is lib's `util/silo` (pure where it can be, so the editor runs it in the
browser). The editor is the front end in use; this package is the command line, kept small.

Each job is implemented once, in lib `util/silo`, with the command line and the editor as two front ends to it. silo
grew from a desktop prototype (*What the prototype had*), then by what the editor needed: someone may one day run silo
on their desktop, where gating matters more than in a browser tab, which is already a sandbox, but nobody does yet.
Where a job seems to be missing something, the prototype is the first place to look.

## The model

- **Baseline: static facts.** When a library is added, its code is analyzed and what it can do is recorded. The
  baseline is made when silo starts keeping `.silo/` (the first `silo install`; in the editor, as a project opens), recomputed after
  each install (in the editor, as the dependencies change), and spot-checked at each call: an entry of another version
  than the one running says nothing of it. It changes when dependencies change, never because of runs.
- **Optional.** A project can go without one. Then the policy decides every package call, and what's lost is tracking:
  how the dependencies change over time, and how the project's use of them does. A missing baseline should be rare,
  and isn't an error.
- **Policy: your stance.** Your default, or your org's (the shared contract, then yours), for the trust-on-first-use
  prompt: whether a call outside what the baseline says is allowed, denied or asked about.
- **Exceptions: in the run.** When a call's outcome differs from the policy's default, the run records it in its
  `runs/<user>.jsonl` envelope. "Always allow" also updates your policy, and it stays in the run record in case you
  never commit your policy file.
- **At the call.** A package's call outside its baseline (or with no baseline) is the policy's to decide, the same as
  the program's own calls: allowed, denied, or asked; and recorded in the run, however it was decided.

## The files are the interface

How much of silo's complexity can its command line hide, since "a lot of these things are things silo does under the
hood that result in files that silo can then go and read but really any other program could read provided it was
familiar with the shape of silo's artifacts" (the user, 2026-11-25)? Commands made to see something while testing it had
stayed, and some said nothing for weeks because nobody ran them.

So: **the files are silo's interface, and a command is for what a file can't do.** A command earns its place by doing one
of three things; one that only prints what a file says, or what can be worked out from the code, is a reader silo
happens to have, and lives in `util/silo`, where the editor and a test call it.

1. It **witnesses**: silo has to be there as it happens (a run, an install).
2. It **stops** something (a merge, a call).
3. It **records a decision** only a person can make.

### The commands

| Command | For | Under the hood |
|---|---|---|
| `silo check` | stops a merge | the ledger's drift, untested and unowned code, what the runs did beyond the baseline |
| `silo status` | a person's decision about a feature | writes the ledger |
| `silo install` | witnesses the packages change | nothing under a week old; makes `.silo/` and the baseline, syncs it, says what grew |
| `silo test` | witnesses CI's tests | which tests a change needs, run with silo's reporter beside the runner's own, and what each did kept for the next run (*Tests by feature*) |
| `silo run <command>` (not built) | witnesses the program, and stops its calls | the policy at each call; the run's envelope and evidence |

`run` isn't built: what makes it worth building is a program run where nothing else gates it, on a desktop. The editor
gates its own runs, util/mcp's broker gates MCP tools, and `silo test` does `run`'s part for CI's tests. `install` keeps
Anticipate and Track for a repository worked on outside the editor; the first one starts `.silo/`. The rest is a file's,
or the editor's: deleting a feature is an edit somebody reviews (the editor shows lib's `removalOf` plan on a way in,
*What … reaches*, and `silo status` records it removed), a tombstone's restore is a `git checkout`, and
`last-run/reach.json` is the editor's `build/reach-record.ts`.

### The files

Paths are lib `layout.ts`'s, the shapes its modules'. *Trust* is what a reader may act on, below.

| In `.silo/` | Holds | Shape | Written by | Trust |
|---|---|---|---|---|
| `features/<feature>.json` | what's been decided about one feature: a file each, named for it (`layout.ts` `featurePath`), holding its `name` | `ledger.ts` `LedgerEntry`, with `$version` and `name` | `silo status`, or by hand (the editor reads it) | decision |
| `policy.json`, `policy/<user>.json` | the rules: everyone's, then one person's over them | `policy.ts` `Policy` | by hand; Always allow, at a call | decision |
| `notes/<user>/<file>.jsonl` (any collection of annotations) | a person's notes, each on a span | `annotations.ts` `Annotation` | the editor | decision |
| `baseline.json` | what each package can do, what the code uses of it, and what that can reach | `audit.ts` `Baseline` | `silo install`; the editor's capabilities extension | derived |
| `versions.json` | the version each dependency loads at, where no lockfile says | the editor's `workbench/versions.ts` `VersionsFile` | the editor's resolver | derived |
| `last-run/reach.json` | what each test ran, by statement: each file's statements by start line, with the tests that ran each | `observed.ts` `ReachRecord` | the editor's `build/reach-record.ts`, by hand | derived |
| `runs/<user>.jsonl` | each run: who, where, on what code, what it did and was stopped from doing; a test run's tests, each `<file>#<titles>` and how it came out | `evidence.ts` `RunEnvelope` | the editor, as every run ends (a preview's page, as it goes); silo's node:test reporter; util/mcp (kept local unless shared) | claim |
| `evidence/<user>/<environment>/<file>.jsonl` | what those runs saw, by span: a statement ran or not, a value's types and whether one was nullish, a branch's arms taken, a function's kinds of impurity; each with the runs it rests on (1, 3, 10, 30 or 100 at least), and what its counts claim once past 30 runs and 100 tries (`claim`: `neverRan`, `neverNullish`, `onlyArm`, `pure`). Not how often or when, so a run that behaves as the ones before changes no line | `evidence.ts` `StableObservation` | the editor, as a run ends | claim |
| `vouches/<user>.jsonl` | a test that passed, and the fingerprint of all it reached | `select.ts` `Vouch` | the editor's commit | claim (evidence for which tests run) |

Beside them, `.gitignore` (`!*`, then `/local/`: everything in git but `local/`, whatever the repository's own rules
say) and `.gitattributes` (`*.jsonl merge=union`), which silo seeds and adds to.
`local/` is this machine's, never in git, and nobody's contract: runs kept local, every count behind the evidence
(`local/evidence/`, `Observation`: how often, how strong, the last run), value samples, traces, recorded results, the
editor's reach, coverage and edit history, and its copy of `baseline.json` or `versions.json` until the
repository commits one.

Whose a file is, is in its path: anything a person or their runs write is in a file named for them (a slug of their git
identity), and evidence is also by environment (the machine's name as its user set it, runtime, engine, OS). So two people
never write one file, and a line file merges by keeping both sides.

### Trust

Any program can read these, so any can write them. A name on a line is who says so, not proof. What a reader may do with
one depends on which of three it is:

- **A decision** holds once it's merged: its review is the commit. A pull request's own change to one is part of what's
  being reviewed, so what CI enforces on that request has to be read knowing it may have just changed.
- **Derived** can be worked out again from the code, the packages or the tests, so a reader that doubts one can.
  `reach.json` is the exception in practice: made by hand from a dispatched run, taken as it is.
- **A claim** is somebody's word about what happened on their machine. It's evidence: it can be shown, asked about and
  weighed with other evidence, and what stops a merge doesn't rest on it alone. A vouch is one, and not an instruction to
  skip (the user, 2026-11-25): it joins the corpus of runs that decides, in CI, whether a test needs to run. Beside it
  are CI's own runs of the test, what the change reaches, and what each test was seen to reach, which a vouch also adds to
  (`ranReach`). It tips the answer only for a test the change touches, that CI has run at least three times and
  within a week, that hasn't failed or flaked in that week, and whose runtime is CI's or has agreed with it before; and only
  while everything it reached is as it was. A pull request and the weekly run weigh nothing: they run everything. So a wrong
  one costs at most the time until CI next runs the test itself, a week at the longest.

### Versions, and what a writer keeps

What's written above is what the code does, and another program can rely on it:

- **A version where a meaning can change** (lib `layout.ts` `VERSIONS`). Each line of `runs` and `vouches` says
  `"version": 1`; `baseline.json` says it once, each feature's file `"$version": 2` (1 was one `features.json` of them
  all), `policy.json` 1, `last-run/reach.json` 3 (by statement) and `versions.json` `"format": 3`. Evidence and
  annotations name how their spans are made instead (`"key": "bablr1"`). None, in a file from before, is the first. A
  version changes only when a reader of the old one would misread the new; a new field or kind doesn't change it.
- **A reader meeting a version it doesn't know** skips the line, or refuses the whole file. A whole file is one it would
  otherwise write over.
- **A writer keeps what it doesn't know.** The ledger keeps a field it doesn't list, after those it does. Evidence keeps
  a kind it hasn't heard of, and a field on one it has, when a run is folded in. A vouch file keeps a line it can't read.
  Runs are only ever added to.
- **A reader that isn't silo**: `test/reader.mjs`, plain JavaScript with no `util/silo`, reads each file from what this
  section says of it (`node test/reader.mjs <repo>`). `test/files.test.ts` writes each with `util/silo` and checks that
  the reader reads the same back, and that a newer version is skipped or refused.

### The four jobs

| Job | Question it answers | Command | Editor | lib `util/silo` | In `.silo/` |
|---|---|---|---|---|---|
| Anticipate | What could this package do? | `install` | the capabilities extension's `baseline.ts`, reading packages in its worker | `detect`, `audit`, `slice`; `packages`, `deobfuscate`, `purity` (unused, below) | `baseline.json` |
| Track | Has a package started doing something new? | `install`, `check` | the resolver takes nothing under a week old; what grew, where it's imported | `audit`, `install`, `evidence` (`syncPackages`, `settledCaps`, `beyondBaseline`) | `baseline.json`, `versions.json`, `runs/` |
| Remember | What does my program do, what ran, how has it grown? What's been decided about it? | `status`; `run`, as what it leaves | coverage and what went through code, notes, the Margin's kept runs, the ledger's drift in Problems, the Work view | `evidence`, `runs`, `outcomes`, `features`, `graph`, `history`, `ts-analysis`, `typescript`, `git-snapshots`, `annotations`, `traces`, `layout`, `ledger`, `work`, `cost`, `observed` | `runs/`, `evidence/`, `features/`, `notes/`, `last-run/` |
| Gate | Should this call happen? Does the code keep to what's decided? Which tests must run? | `check`, `test`, `run` | the bridge's `decide` (the prompt), the debugger's capability stops | `policy`, `enforce`, `reach`, `select`; util/mcp's broker for MCP tools | `policy.json`, `policy/<user>.json`, `vouches/` |

Choosing which tests a change reaches and deciding purity statically are Anticipate (the heuristic floor); what runs
observed, reach and purity seen, is Remember (the runtime ceiling). There's no fifth job.

## What the prototype had, and where it is now

The prototype is `~/Documents/GitHub/silo` (its README is the design doc). Its pieces:

| Prototype | What it did | Now |
|---|---|---|
| `silo <script>` (runner) | Drift check, then bundle the script with a capability broker injected and run it, prompting on any new scope; grants persisted, runs recorded, confidence updated | **No desktop runner.** The decision core is lib `util/silo/enforce/decide.mjs` (used by util/mcp's broker); the editor gates its own runs |
| BERNARD / JUDICIAL | A redline nothing can auto-approve (secrets, `rm`, `eval`, system dirs, unknown hosts), then a pluggable decider (a command, an agent, you) | `enforce/decide.mjs` (`redline`, `judicial`) |
| `silo audit` | Per dependency: the members your code imports, joined with what that slice can reach (tree-shaken, deobfuscated with webcrack ∪ wakaru), diffed against `.silo/baseline.json`; exits 1 on drift | `audit` (the import surface and builtins) and `slice` (the baseline's join) are live; deobfuscation (`packages`, `deobfuscate`) is cut off |
| `silo install` (cooldown) | Nothing published in the last week; a breadcrumb for the runner when the lockfile moves | `silo install` |
| CI gate | The audit in CI, as a GitHub Action (`action.yml`) | Not carried over |
| Two static engines | TypeScript's call hierarchy (precise, under-reports) and tree-shaking (over-reports); their disagreement is the blind-spot detector | `detect`/`reach` (pattern-based); the TypeScript reading is in `ts-analysis` for history, not capabilities |
| Confidence | Runs raise it, edits decay it (Wilson lower bound) | `runs.ts` `confidence` |
| Deno backend | Permissions as a stronger box than the in-process broker | Not carried over |
| `review`, `--reviewed`, `--waive`, `accept <ref>`, provenance | Per-function "have you read it", the AI-approval axis | Dropped on purpose: most code is AI-written |
| Fail-loud (`design/fail-loud.md`) | Value invariants: AI code hedges (`?.`, `??`) on values your code guarantees, turning a crash into a silent wrong answer; guard at trust boundaries, let internal invariants fail loudly; invariants learned from recorded runs, human-gated | Under Remember: runtime evidence (value and branch observations per span) and insights' "what could go". Its static half leaned on `strictNullChecks`; TypeScript here is relaxed by choice, so runs are the route |

## Modules nobody uses

These are in lib `util/silo`, but nothing in the editor, the command line or the rest of lib imports them. They're
lib's to keep or drop:

- **`packages`**: a package's capabilities, from bundling the slice of it you import. It's the only thing that uses
  `deobfuscate`, so that's unused too in effect: the prototype's package analysis, cut off when `audit` was ported. A
  package whose calls the scan can't see is still caught where it matters, at the call: the gate decides it, and the
  run's effects keep it.
- **`guard`**: a runtime type check at a boundary (a value against its declared type), reacting through a pluggable
  handler (record and keep going, throw, or hand to a broker): the runtime target for type-generated asserts,
  fail-loud's type-derived half. It belongs with fail-loud, under Remember, not with the gate.
- **`purity`**: the static purity check (*Purity*). Nothing shows its verdicts; runs' `purity` evidence is what's read.
- **`test-features`**: features grouped from the code tests ran; the view that showed them was removed.

## Design: one silo, two front ends

What silo is once the command line and the editor are reconciled: each job implemented once in lib `util/silo`, the
front ends only presenting it. The prototype's AI-approval (approve, waive, review, provenance) isn't coming back. Nor is
a separate approval step for packages: everything a person decides lives in their policy.

### Principles

- **Facts in the baseline, decisions in the policy, outcomes in the runs.** The baseline only records what code can do.
  The policy says what's allowed (the shared contract, then yours). A run records what happened, including each
  exception to the policy. Nothing else holds a decision.
- **Git is the review.** A change to `baseline.json` or a policy file is reviewed the way code is: in the commit that
  makes it. No command exists only to approve.
- **The same answer from both front ends.** Same analysis, same files, same decision core (`enforce/decide.mjs`), same
  run record. Where a front end can't do something (no node_modules in the browser, no terminal prompt in the editor),
  it reads what the other one wrote instead of computing something different.
- **No command for what a file can do.** One witnesses, stops, or records a decision (*The files are the interface*); a
  job isn't enough, and neither is wanting to see something while testing it.
- **The run is the gate, everywhere.** There's no separate check: a program run through silo is gated at each call, and
  where nobody can be asked (CI), a call that's needed but neither in the baseline nor allowed by policy fails the run.
- **TypeScript reads the code, everywhere.** The editor reads it off its TypeScript server's tree; `silo` bundles a
  pinned TypeScript 7.1 and reads every project with it, whatever the project has (no tsconfig: TypeScript's defaults).

### Each dependency, seen four ways

Anticipate and Track watch a dependency from both sides, and its usage. Each view is narrower than the one before it:

| View | Question | Changed by | Today |
|---|---|---|---|
| **The package** | What can its own code do? | A new version | `baseline.packages[name].caps`: lib `detect` over every code file of the package. Live in both front ends; what `grew` is recorded on |
| **Your usage** | Which of its exports does your code import and call? | Your code | `baseline.consumer[workspace][spec].members`, by lib `consumerOf` in both front ends: both from each file's import surface (`surfaceOf`): the editor off its TypeScript server's tree, the command line with the TypeScript 7.1 it bundles |
| **The join** | What can the part you use reach, tree-shaken? | Either side | `baseline.consumer[workspace][spec].caps`: lib `sliceCaps` (rolldown tree-shakes the package's files from the members you import; `detect` reads what's left). The editor's off each tarball, in the package worker with `@rolldown/browser`; the command line's off node_modules with rolldown (`ensureBaseline`). Which uses to slice, and which joins to keep, is lib's (`joinsWanted`), so either front end leaves the other's file as it is |
| **Runs** | What did it actually do? | Running it | Each run's effects, by package (`runs/<user>.jsonl`); the editor's debugger gates and counts them |

As everywhere in this project, the heuristic is the floor and what runs derive is the ceiling: the analysis answers
before anything has run, and the runs say what's true. In sets the order reads the other way: the package should
contain the join, which should contain what ran. "Should", because `detect` is a pattern scan and can miss things. The
signals are in the gaps:

- **The join grew from the package's side.** A new version reaches more through the members you already use: the
  supply-chain signal.
- **The join grew from your side.** Your code started using a member that reaches more (`fetchAll`, and with it `net`):
  is your relationship to this package still the one you approved?
- **A call the join didn't predict.** A blind spot in the analysis, or a package hiding what it does. It never just
  happens: the gate stops it before it's made and asks (allow, allow always, deny), and the answer is recorded in the
  run as an exception to the policy.
- **The join allows what no run used.** A candidate for a narrower policy (least privilege). In the editor, from its test
  runs: an allow rule none of the runs kept has used is a problem on the rule, with a quick fix that takes it out, and never
  removed by itself (workbench/capability-confirm.ts). The baseline's join isn't checked this way, nor whether the code
  could still make the call.

How it holds:

1. **The baseline holds the join, not just the package.** Each `consumer` entry keeps its slice's `caps`, and the gate
   decides a package's call against them (lib `settledReach`: the joins of every spec your code imports of it, else the
   whole package's caps for one it doesn't import itself, and only while the baseline's version is the one installed).
   A slice that can't be built keeps the whole package: the safe side. The editor reads your usage off the TypeScript
   server it already runs (the capabilities plugin's `_capabilities.surface`), as code changes.
2. **Growth is a fact, not a pending state.** A package that can do more isn't held for someone to accept, which would
   store a decision in the facts. The baseline takes the new facts at once and records where each new capability came
   from: the package's `grew` the version (`{"net": "2.3.1"}`), a `consumer` entry's the members that brought it in,
   else the version (`{"net": "fetchAll"}`; lib `syncConsumer`), dropped once it's no longer reached. What it could do
   when it was added is `settledCaps`; a grown capability is outside the baseline at the call. Nothing grows when the
   baseline is first made, or for a package just added (trust on first use). `silo install` prints what each upgrade
   added; nothing blocks at install.
3. **Policy decides at the call.** A package's call the baseline doesn't cover (a grown capability, none kept, an entry
   of another version) asks by default, as any call outside the baseline does, and the run records how it went. "Always
   allow" writes your policy (`policy/<user>.json`), which is the approval, reviewed in its commit; a project can make
   the default deny in its shared contract. Where nobody can be asked (a live run, CI), the policy decides alone and what
   it would ask about is refused.

### Where analysis lives when TypeScript 7 arrives

The editor reads code inside tsserver, through plugins: capabilities (its findings, `_capabilities.surface`), insights'
`_types.at`, history (`_history.read`) and tsval's canary. TypeScript 7's native language server is Go, speaks LSP, and
loads no JavaScript plugins, so when the editor's TypeScript (pinned through `monaco-vscode-api`; 6.0.3 today) moves to
7, they all lose their host, whatever parser they use. We choose when that happens. So:

- **The readings are lib's, behind one seam.** `findReach`, `surfaceOf`, `ts-analysis` and `typed` (`typesAt`,
  `typeAtStart`, `statementsOf`) take `ts` (or a `TsHost`) and run on 6.x and 7.1 alike (`astOf` adapts 7.1's AST
  module). A plugin is a thin adapter, and a TypeScript 7 adapter is the other one (`typescript.ts`, silo's).
- **A plugin only answers requests.** Capabilities' findings are the extension's own diagnostic collection
  (`findings.ts`), not injected into tsserver's, which is the shape a TypeScript 7 host has.
- **ESLint has a TypeScript 6 of its own.** Every lint plugin with type-aware rules is written against the classic API
  through typescript-eslint, which doesn't support 7 (TypeScript's own advice is to run 6 beside 7 for it), so ESLint
  will stay on 6 long after VS Code is on 7. It runs in a worker: the real ESLint under almostnode, from a toolchain the
  build traces and packs (`lsp/eslint-toolchain.tgz`), reading the workspace through the workspace runtime as tooling
  reads. A repository's own `eslint.config.*` is what it lints with (the preset when there's none, or when it fails to
  load, said as a problem on the config): each file's the nearest above it, as ESLint 10 finds it, from the folder
  `eslint.workingDirectories` gives, read as the desktop server reads it, an ESLint per working directory. The config's
  code runs in the worker, whose network is shut once the toolchain is fetched, over a read-only workspace. Its types
  cost a Program beside the TypeScript server's (measured 2026-10-14: about 90 MB on the demo, 200 MB on a mid-sized
  repository, 450–550 MB on one this editor's size, or about 135 MB rooted at the open file); once VS Code is on 7, the
  classic Program in tsserver goes away, so this one is what's left of it rather than a second.
- **A TypeScript 7 host for the rest**: an extension asks VS Code's TypeScript extension for a 7.1 API connection to the
  server it already runs, and adds what a plugin added to the server's answers (diagnostics, hovers) as LSP middleware
  (Jake Bailey, TypeScript team, 2026-10-14: "you can ask our extension for an api connection, and we support lsp
  middleware proxying"); 7.1's `API.fromLSPConnection` is that connection. It waits on VS Code shipping 7.1.

### Which tests reach what

One record, two uses. **Selection:** run the tests a change could break, not all of them. **Features:** a test is a way
in every repository already has, and its file and title name what it's for; what it ran says whose code it is
(*Declared against observed*).

What a test ran is counted by our own instrumentation, never V8's, because it has to run in the browser. It stays on the
machine that measured it: the editor keeps each test's lines run, by file, in `.silo/local/reach/`, and a run's values
and traces are never in git. What's committed is `.silo/last-run/reach.json`, by statement, from a run of every suite
(the editor's `build/reach-record.ts`), which ownership and areas are held to (*The feature ledger*).

Unit tests' reach mostly gives features and selects well; a suite whose tests share one session doesn't. Measured over
this repository's history (2026-10-22), each architecture test reached about 340 declarations, most of them ambient (hub
traffic, logging, file reads, the type loader), and async work one test starts can land in the next. That's why the
editor's in-editor specs aren't selected by reach (*Tests by feature*).

### Tests by feature, in your face

A first-class view of every test, attributed to its feature, that says when a feature's tests should run again because
you touched its code, and that stops running old tests that have stayed green (the user, 2026-10-29). It's silo's, for
any repository and any test runner, in both front ends; the editor is its first user (Features and Tests, the Work
view, `runs_affected` and `runs_tests` for agents).

**What a project gives it.** Four things, each read through an adapter, so nothing assumes one stack:
- **Features**, declared in the feature ledger (*The feature ledger*): a feature's name, what it's for, its status, the
  code it owns and the tests it claims, so a test belongs to a feature by declaration, not by inference.
- **Tests and their outcomes**: a test is its file and its titles; outcomes come from the runner's own report (TAP,
  JUnit XML, a runner's reporter API), so any runner that reports works.
- **Reach**: what code each test ran (*Which tests reach what*), with an identity a reformat or a comment doesn't
  change.
- **Changes**: what a diff changed, between a base and HEAD.

**What silo keeps and decides** (lib `util/silo`, pure: records in, answers out):
- **Each test's history, from the CI's own** (lib `outcomes`). Every run of every test: its commit, outcome, attempt (a
  pass on a retry after a failure is a flake, kept as one), duration and where it ran. Nothing is recorded for it: a CI
  already keeps each run, its attempts and each job's log, and the runner's report in a log says how each test came out.
  A CI adapter reads that history (GitHub Actions' first) and a runner's reader the report (node:test's first);
  `standings` answers per test: its last verdict, when it last failed, its flakes and its streak, as far back as the CI
  keeps logs.
- **And from the test runs kept in git** (the user, 2026-11-28: "tests should produce run entries"). A test file's run
  is a run, so its entry in `runs/<user>.jsonl` carries its tests, each as `<file>#<titles>` (file first: a test is
  told apart by where it is) and how it came out; a file that failed as a whole, not loading, is `<file>#` failing. The
  editor writes it as a test file's run ends; silo's node:test reporter, outside it. `runStandings` answers per test
  from them, whoever ran it and wherever, and they're committed with the work, so the history isn't the CI's retention:
  Features and Tests' Runs column, debug-mcp's `runs_history`. CI's own runs write none (nothing commits from CI): its
  column is still its logs.
- **Selection by test, from reach and the history.** A test runs when the change reaches its code, it failed or flaked
  lately, it's new, or nothing has recorded what it reaches. Otherwise it **rests**: after 20 green runs in a row,
  skipped until a weekly full run refreshes every test's reach and outcome. Retiring a test outright is a decision with
  a reason, in the feature ledger, as a feature's removal is; a test never retires itself.
- **The states**, one word each, wherever a test or a feature is shown:
  - **passing**, **failing** and **flaky**;
  - **touched**: code it ran has changed since it last ran;
  - **resting**: green a long while and not reached, so skipped until the full run;
  - **new**: too few runs to trust;
  - **untraced**: never run here, so what it reaches is unknown.

**The interface**, the same in every front end. The feature is what you look at; its tests are under it. Each feature
has its status, a strip of its last runs and its history in a few words ("flaky, last failed 2 days ago", "green 41
runs", "failing since b98c0fc2"); opened, each test with its own strip. An edit is what brings a feature forward:
every feature whose tests ran the changed code turns *touched*, first, with "Re-run N", exactly its tests. You don't go
looking: the touched tests run in the background when they can, and whatever hasn't run by then runs before the
commit (decision 12). Two rows are never hidden:
- **Unattributed**: tests no feature claims and files no feature owns, counted. With features declared it's empty: code
  no feature owns is an error (*The feature ledger*).
- **Declared against observed**: a test that declares one feature but whose reach is mostly another's code. That's how
  a boundary drawn in the wrong place shows itself. The editor's `build/reach-record.ts <reach>` reads it from a folder
  of each suite's reach (`COVERAGE=1` locally, a dispatched architecture run in CI, as artifacts: the admin app and the
  monaco-vscode-api component counted by their own builds, and the API's tests in workerd by `COVERAGE=1 npm test`, its
  job `api-reach`). By statement, among those few tests ran: by file, a session loading nearly everything makes nearly
  everything look shared (a test's median share of its own features' code was 6% by file, 40% by statement). Much of what
  it shows is a dependency (ESLint's tests run almostnode), not a mistake: it says, and a person decides.

**Tests that lean on each other (decision 15).** A suite whose tests share one session in order, some relying on what an earlier one
left, breaks when one test inside it rests. So a test that sets up its own state rests on its own, and a suite whose
tests share a session rests as a whole file, so no repository has to rewrite its tests first. The editor's are written
the first way.

**Vouches: a local pass CI can take.** Tests run as part of committing, and the commit tells CI they passed. CI decides
for itself whether to run them again. It's a deliberate exception to CI counting only its own evidence, so it carries
its own bounds (*Trust*):
- **What a vouch is.** Made at commit time by whatever commits, in `.silo/vouches/<user>.jsonl`, a file per person so
  collaborators' merge. A line per test: its id and outcome, who ran it and when, the runtime and tools it ran on, and
  what it ran. It holds only while the commit still has every one of them, so code edited after the run makes it lapse,
  with nothing to forge around.
- **What CI does with it.** A selected test runs anyway when it has no current vouch, CI hasn't run it itself within a
  week (decision 16), it failed or flaked lately in CI's history, or it can't run where vouches are made (a browser suite, say).
  Otherwise CI skips it, recorded as vouched by whom and when, so a vouched pass never reads as CI's.
- **Audits (decision 17).** CI runs a few vouched tests anyway, at random, as many as a setting says, zero included: the effort goes
  into knowing which code warrants which tests, so a vouched test that still needs running is selected for what
  changed rather than sampled. One CI fails that a vouch said passed stops that person's vouches counting for a while,
  and says so loudly: a local setup that disagrees with CI is a finding.
- **What it doesn't stop.** A vouch forged on purpose: a key in a browser or a laptop isn't one CI can trust. The
  window, the lapse and the audits bound what a wrong one costs. Anyone who can push can vouch (decision 18).
- **Different runtimes (decision 19).** A pass vouches for the runtime it ran on. A vouch counts on another runtime only for a test
  whose outcomes have matched on both before (the editor's case: tsval where vouches are made, Node in CI); CI isn't
  made to run tsval for it.

**`silo test`** (decision 20) is the CI step, for any CI: `silo test --files <globs> --run <runner>` asks which tests the change needs,
runs them with the project's own runner, and takes the report back. It selects (lib `select`) from the change since
`--base` (the push's `before`; none runs everything), the vouches and the workflow's own runs, runs the runner on the
files selected with silo's node:test reporter beside its own (a line a test, with its file: src/reporter.mjs), and reads
each test's outcomes back from earlier runs' logs; nothing is committed from CI. A test's reach is static, what its file
reaches in the declaration graph (`./graph`), dynamic imports followed, so a test runs for any change to code it could
run; and finer where a run says what it ran (`ranReach`): the files of its latest editor vouch that still held of the
code at the push's base, the push's changes by file as well as by declaration. Code a test didn't run can't change how
it comes out unless a file it ran changes, and then it's touched; a vouch that didn't hold at the base says nothing, and
static reach stands in. That run was tsval's, so a path only Node takes isn't in it: the weekly full run catches that. A
test that rests isn't in a run's log, and CI's runs are read back only so far (20), so each run carries every test's
standing as its selection found it (`silo:standing`, a line a test) and the next goes on from the latest; otherwise a
resting test's passes leave the window as it rests. A run whose job failed before its tests is neither a pass nor a
break.

**The editor's vouches.** Each passing tsval test is held to every file of the program's it ran (its own included), and
to what ran as its modules loaded, by its contents' git id, not by declaration: the editor's TypeScript and CI's needn't
fingerprint alike, while a git id is the same anywhere. Each package its run loaded is held by its installed
package.json, so an upgrade lapses it. They're kept in `.silo/local/vouches.jsonl` until the next commit carries them in
the committer's `.silo/vouches/<user>.jsonl`. The commit runs first what hasn't run: the touched tests, and those whose
last run is older than a file it ran, each file's run vouching as any does; one that asks for a capability, or isn't
reached in two minutes, is left to CI, and the commit says what ran and how it came out (the Source Control view's
message, the commit button's, `git_commit`'s `tests`). The terminal's `git commit` doesn't, as `--no-verify` wouldn't.

**Would it fail if its subject broke** (the editor's: RUNNING.md, *What a file's tests notice broken*). A test that
stays green may be guarding or may not look. The editor breaks what a file's tests ran, a statement at a time (skipped,
as if deleted, by tsval: no file is written), and keeps, per statement, which tests failed for it; a test that noticed
none of those tried is listed as a drop candidate, decided as a feature's removal is. The command line has none: a
mutant there is a file rewritten under the runner.

**The in-editor specs aren't selected by reach.** Every spec boots the whole workbench, so each has run the top of
every module it loads, and a change to the editor's code reaches all of them: replayed over 52 commits, 33 needed all 25
traced specs even with reach as fresh as the commit before, and by line no better. What pays is what the suites are made
of: the architecture workflow runs only for a change to it (`paths`), and weekly for what changes upstream.

**What no run reached** (the editor's `tests.affected`, `runs_affected`'s `by`). Reach selects by what tests ran, so a
change to code no test ran would select nothing, which a full run was the only safe answer to. That code's tests come
from what's known without running it, in order: the tests that ran what imports it, or the test files that do (an
import, `import()`, `require`, `new URL`, a workspace package's name and its exports), past importers no test ran
either; a test that names it or what imports it by path (one that starts it as a program: a harness, a reporter, a
build script); its package's tests (any that ran a file in it, and its own), or the package around it. A package's
manifest, tsconfig or vite config takes its package's; the repository's own, every test. A workflow is not code here:
what CI does with a change is its own. Replayed over 80 commits against `.silo/last-run/reach.json`
(`node --import tsx build/selection-replay.ts` in packages/editor), where 20 had run everything, none does: the median
commit runs 13 of 2,135 tests. The editor builds what imports what only when a change needs it and keeps it until a
code file or manifest changes (`editor.workbench.test-runs.statics`).

### Purity: decided statically, checked by runs

Which functions are pure, to show later (memoizing, replaying a call safely, explaining a function). Mostly decidable
statically, under assumptions that are written down:
- **Getters and setters:** no hidden side effects; accessors declared in the program are treated as calls.
- **Proxies:** none flow in.
- **Built-ins:** not monkey-patched. A table classifies them: `Math.*`, non-mutating string and array methods and `JSON`
  are pure; `push` and `sort` write to their receiver.
- **Types:** honest enough to resolve calls; a call through `any` comes out unknown.
- **Throwing and allocating** aren't effects.

A fixpoint over the call graph gives each declaration one verdict:

| Verdict | Meaning |
|---|---|
| pure | No writes outside its own allocations, no I/O, no nondeterministic reads (`Date`, `Math.random`, `crypto`) |
| reads-state | Pure, but reads mutable state from outside (memoizable only with invalidation) |
| mutates-args | Writes only to objects it was passed |
| pure-if | Pure if the callbacks it's given are; resolved where the callback is known |
| effectful | Anything else |
| unknown | Dispatch through an interface with many implementations, dynamic property access, `any` |

The check is lib's `purity.ts` (`purityReader(ts, program)`, lazy: a function's verdict reads only what it reaches). The
I/O half is `reach`'s (fs, net, exec, env). Static verdicts are recomputed, not kept: they say nothing the code doesn't.
Over this repository's own code (2026-10-24), four functions in five got a definite verdict (about 22% pure, 52%
effectful). The unknown fifth is mostly what runs are for: dynamic dispatch (through an interface, a function-typed value
or `any`: TypeScript here isn't strict), where tsval sees which code ran, and external packages. Its errors run toward
unknown and effectful, not toward a wrong "pure", which is what memoizing or replaying a call needs, once a write through
a local holding what a call returned (an alias) counts as a write outside unless the local was made there, a name read
as a property access's base is seen, and a module's `const` holding a Map, an array or an object reads as state. What's
left approximate: getters and Proxies (assumed absent), a nested function's effects counted whether or not it's called,
and a call through a value the checker resolves to its declared type only.

Runs check it. tsval makes every assignment, so it tells, for each call on the stack, four kinds (`EscapeEvent.kind`): a
`write` outside it; an `effect` (a timer set, and what the embedder watches and tells: the debug worker's console, each
gated call made, refused or stood in for, a package's call through its own `fs`); a `nondeterministic` read
(`Date.now()`, `new Date()`, `Math.random()`, `performance.now()`, `crypto`'s, seeded under the event loop yet not the
same from one real run to the next); and `unwatched`, a call into a host function that's neither one of ECMAScript's
built-ins nor watched (a package's, almostnode's `path`), which could have been any of them. The debug worker reports
each function that ran (its calls, how many were impure each way, the first impurity), and a run's are folded into the
evidence as the `purity` kind (lib evidence.ts `foldPurity`) at the span standing for the function, fading as the
others do:
`{"kind":"purity","span":…,"calls":…,"impure":{"write":…,"effect":…,"nondeterministic":…},"first":{"kind":"write","at":…}}`,
with `unwatched` and `unseen` beside them. Runs add answers for unknowns; counterexamples (a write from a function
judged pure means an assumption broke, which is a finding); and confidence, phrased as "seen 4,000 times, never impure",
not "pure". instrument.ts sees statements and values, not writes, so code that runs in previews gets no purity from
runs. Not seen: a write inside a package's own code to what the program handed it (behind `unwatched`), a RegExp's
`lastIndex`, a getter on a host object.

### Derived history: features, reach, what runs say

Commits are a poor record of change: they happen when tooling needs one (a push, CI, a deploy), so their messages become
noise, and keeping a useful history takes discipline. Here **history is derived from what the code is and does, never
written**, deterministically: fixed rules over computed facts, no model. Commits keep only their mechanical jobs
(checkpoint, transport, CI trigger); nothing depends on their ids or messages, so it survives rebase, squash and
force-push.

Layers, each a pure function of the code's snapshots (git commits, or the editor's edit bursts) and the runs against it:

1. **Spans**, with an identity that follows them through moves and reformatting (BABLR; editor RUNTIME-EVIDENCE.md,
   *Durable annotations on spans*).
2. **Reach** (`graph.ts`): a declaration graph — top-level declarations, imports and module bodies, each with an AST
   fingerprint so formatting isn't a change; edges are the names a declaration's code uses, imports resolved through
   re-exports and the program's own packages' `exports`. A feature's roots are the names its registration uses; a module
   body runs what it imports; workers' top-level listeners and hub names built at run time are ways in too. A changed
   declaration (not merely moved) is walked back to the features reaching it. There's no call graph inside a
   declaration: using any name in a function reaches all of it.
3. **Features** (`features.ts`, `history.ts`'s events): a way in (a command, view, setting, button, terminal command, URL
   parameter, agent tool, hub request or subscription, a core module) plus the code it reaches. Introduced when its way
   in appears, changed when code it reaches changes semantically, exercised when a run reaches it, removed when its way
   in goes.

TypeScript 7 reads the code, behind one seam (`graph.ts`'s `DeclarationGraph` and `Analyzer`): one compiler for a whole
replay, each snapshot a filesystem layer over the last, nothing checked out; the checker says what a name is. Its one
blind spot: a method reached through an interface-typed object resolves to the interface's member (the API has no "find
implementations"). In the editor it's live from edits (`extensions/history`): its tsserver plugin reads the program the
in-browser TypeScript server holds, unsaved edits included (`ts-analysis.ts`, `_history.read`), on each pause, and the
History output says which features the edits added, removed or changed, and whether runs used them. **Nothing derived
from edits is kept**: once you commit, the commit tells it; tries undone before any commit leave no trace.

The feature layer, as history, is parked (the ledger's *derived history*): a way in is matched against a hand-written
list of shapes (`features.ts`) that's this repository's (VS Code's APIs, the hub, MCP tools, buttons), and a shape it
doesn't know reads as a removal. What carries to any repository is declared: the ledger's features and their tests.

### The feature ledger: code keeps its place, or goes

Code is easy to add and hard to remove: removing takes an argument, keeping takes none, so a codebase built fast keeps
everything it tried. The weight is code whose reason has lapsed while nothing in the repository knows it, because each
decision lived in a chat and nothing could check the code against it. The ledger flips the default: **a feature keeps
its place by having a current reason; deleting it is priced, cheap and recorded.** Deterministic: fixed rules over
computed facts, no model. It's Remember (what was decided) and Gate (the checks in CI).

- **The ledger:** `.silo/features/`, shared, a file a feature (`layout.ts` `featurePath`: its name as a file name, and
  the name inside), so a feature's history is its file's and two decisions about two features never touch the same
  file. A file that isn't a decision, one not where its name says, or a name in two files is drift
  (`ledgerFileDrift`). Statuses `planned`, `active` (with a reason), `experiment` (with an `until`), `parked`,
  `stopped`, `removed` (a tombstone: where it went, why, and the command that restores it). An entry holds what a
  feature is for (`what`, `docs`), its `area`, what it owns (`paths`, its code; `ways`, its ways in by `features`' keys;
  `tests`), the decision (`status`, `why`, `since`) and the questions still open (`open`) (decision 21). The ledger is the source of
  truth: `silo check` errors on any drift between it and the code. `silo status <entry> <status> "<why>"`, or one click
  in the editor, writes one; `--what`, `--docs`, `--paths`, `--ways` and `--tests` set its fields, or with `--add` add to
  them, and an entry keeps its status and why when they're left out, so a new way in is
  `silo status "<feature>" --ways "<key>" --add`.
- **Ownership (decision 22):** once a repository's ledger declares a feature, every code file is held to an owner by declaration (a
  feature's `paths`, or a test it names), not inferred from reach or tests; tests, scripts and vendored code are code
  too. A file no feature owns is an error (`unowned file`), as is a way in no feature owns, so new code goes into the
  feature it serves in the same change. One owner per file is where it starts, not a rule (the user, 2026-11-03): a file
  is several features' if and only if real coverage shows it (the user, 2026-11-22), so a file in two features' `paths`
  is `owned twice` unless the last run's reach (`.silo/last-run/reach.json`, committed) shows each one's tests running
  it. Reach from static analysis doesn't count. The grain is the file, through `paths`; runs, tests and traces show
  beside it what each feature's code is seen doing, and where that disagrees with the declaration (*Declared against
  observed*). A repository that declares no features has none of these checks.
- **Drift (`silo check`):** stopped but present; removed but documented (its id or paths named in a `.md`); experiment
  expired; lease expired; dead end (a command or view declared and never registered, a setting whose name its code
  never quotes); stale entry (it names nothing that's there); a declared feature's missing path, gone way in or empty
  feature; a way in unplaced or placed twice; unowned file, owned twice; no area, misplaced; no tests; planned but
  built. Each finding names both ways out, change the code or the decision. Every check is an error: `silo check` exits
  1 on drift in CI's `silo` job, and the editor shows the same drift in Problems, on the file of the feature it's about
  (the History extension, which reads the ways in). On GitHub, main's ruleset (in GitHub's settings) needs
  `silo / silo check` on a pull request; admins bypass it, so direct pushes and the editor's commit flow go on, and `cd`
  doesn't deploy after a red `ci`.
- **No tests:** an active declared feature that names no tests fails (`no tests`), unless its `why` says why it has none
  (`no tests: …`), so `silo status` writes the reason: a feature can be broken for weeks with its entry active. An
  experiment or a parked one isn't held to it, and naming a test doesn't show that it fails when the feature's broken
  (*Would it fail if its subject broke*).
- **Prices** (lib `cost.ts`): what deleting a feature frees, by the declaration graph: what's reachable from every way
  in with an entry and not without it — its declarations, the files that are nothing but those, their bytes and lines.
  Code no way in reaches isn't priced, and what another feature owns, and what that reaches, isn't this one's to free.
  `silo check` puts each drift finding's price beside it, and `--prices` lists every entry's.
- **Leases:** an `active` entry kept `until` a date asks again once it's passed (`lease expired`).
- **Areas** (the user, 2026-11-29: "An area each"): one level above features, declared as each entry's `area` and held
  to coverage, since features relate by the code their tests run (lib `observed.ts` `areaReach`, `ledger.ts`
  `declaredDrift`). From the last run's reach, by statement, a feature's tests count the statements they ran that the
  tests of at most 3% of features ran (`FEATURE_RARE`: what nearly everyone's tests run, a session's boot or the runtime
  under it, says nothing), by the area of the feature whose `paths` hold them. `no area`: once any feature has one, one
  without. `misplaced`: one whose tests ran more of another area's code than its own's, judged only from 20 such
  statements (`FEW_TO_PLACE`) and only when the record holds some of its own code. A hierarchy declared, not inferred, as
  ownership is, and verified, so it can't drift unseen. Moving one feature moves its neighbours: their tests run its
  code.
- **Work** (the user, 2026-11-29: "features are the unit, derive the rest"): what's to do, derived rather than written
  down beside the code (lib `work.ts`). Something to build is a feature like any other, in the ledger with status
  `planned`: its `what`, `why` and `area`, the paths and ways in it'll have, and its `tests`, which are what done means.
  Its code isn't there yet, so it isn't held to stale entry, missing path, gone way in or empty feature; once active,
  it is. A planned feature is not started (nothing it names is there), under way (some of it is), or built (each test it
  names is there and every test in them passed in its latest run, `.silo/runs/`), and built while still planned is
  drift (`planned but built`: the ledger is behind). A decision only a person can make is a question in the `open` of
  the feature it's about, shown as a decision on it. The rest of the work is what's already found: a live feature's
  failing tests, an active one untested, and every check's finding, on the feature it's about or, about none, the
  repository's. Parked features are listed with why, not worked. `silo check` says it in a line (`Work: 1 failing,
  2 planned (1 under way, 1 not started), 3 findings; 2 parked.`, the whole of it under `--json`'s `work`); the editor's
  **Work** view (`Silo: Show Work`, workbench/work-view.tsx) shows it by feature, its findings read back from silo's
  problems in Problems, a feature opening at its ledger entry and its tests run from there; agents read the same
  through `work_list` (`silo.work`). Not derived yet: the API's queue, and performance budgets measured over in CI; and
  a planned feature's done is only as exact as its tests (one whose test passes before it's built reads built).
- **Budgets:** bytes per realm beside the performance suite's; raising one is a line in the diff (the editor's
  test/performance.mjs, `scriptKB.<realm>` in performance-budgets.json): the script each realm loaded by the time it's
  idle, decoded, from each frame's and worker's resource timing — the shell, the workbench, the extension host,
  TypeScript's servers, ESLint, cSpell held to budgets about a tenth over what they were, warning past 5% over the last
  green run.
- **Removal** (lib `ledger.ts` `removalOf`), as a change for review: the files only the entry reaches and its files
  that aren't code (a workflow, a page; never a package.json or a migration) that nothing staying names; its manifests
  without its way in (lib `features.ts` `withoutWayIn`: a command with its menus and keybindings, a view, a setting);
  the ledger with its tombstone (restored by a checkout of the files from the commit before); and what's left by hand —
  its code in files it shares, where its way in is registered, the docs that name it. `nothing` when it can take out
  nothing on its own. The editor shows it on a way in (*What … reaches*); a person makes the edit and `silo status` it
  removed.
- **Agents:** CLAUDE.md's *Features*: replacing an approach removes the old one in the same change; an experiment
  starts with an entry, so it expires by default.

Where it lives: lib's `util/silo` (`ledger.ts` for the files, the drift rules and a removal's plan, `declaredFeatures`
and `declaredDrift` for declared features; `work.ts` for the work; `observed.ts` for areas; `cost.ts` for prices — not
`reach.ts`, which is capability reach); `silo status` and `silo check` here, `check` in CI's `silo` job; the editor's
History extension for Problems.

### In another repository's CI

`.github/workflows/silo.yml` is `silo check` as a reusable workflow, failing on drift and on code no feature owns:

```json
"silo": { "uses": "brianjenkins94/editor/.github/workflows/silo.yml@main" }
```

It installs silo's published tarball; a ledger declaring no features passes, so a repository can adopt it first and declare
later. This repository calls it with its own source (`command`), so a change to silo is checked by itself.
