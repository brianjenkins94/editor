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

## How it got here

Three times it was about something else (the user, 2026-11-25). It began as a desktop command line for tracking, waiving
and approving AI-written code: how likely a file was written by AI, which code units were reviewed. Most code is
AI-written now, so that went. Then it was about gating what a program reaches: net, fs, exec, env. Then came runs, and
all that could be learned of a program by becoming its runtime, debugger and interpreter.

Someone may one day run silo on their desktop, where gating matters more than in a browser tab, which is already a
sandbox. Nobody does yet, so silo has grown by what the editor needed and by what it leaves in git. The prototype's parts
that weren't urgent here stayed behind.

The goal is to reconcile the two: each job implemented once, in lib `util/silo`, with the command line and the editor
as two front ends to it. Where a job seems to be missing something, the prototype is the first place to look.

What follows says what exists, then the designs, each dated. The files and the commands are the next section's; where an
older section says otherwise of them, that section is how it got here.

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

## The files are the interface (designed 2026-11-25)

The user, 2026-11-25: how much of silo's complexity can its command line hide, since "a lot of these things are things
silo does under the hood that result in files that silo can then go and read but really any other program could read
provided it was familiar with the shape of silo's artifacts". Its commands had grown without that question: several were
made to see something while testing it, and stayed. In one day (2026-11-25) a dormant list, a weekly cleanup, `coverage`
and a row of `features --score` were found to have said nothing for three weeks, and `remove` to delete other features'
code in 62 of the editor's features, which nobody had noticed because nobody ran them.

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
| `silo run <command>` | witnesses the program, and stops its calls | the policy at each call; the run's envelope and evidence. For tests: which to run, what each reached, and the pass as evidence for the next time |

`run` isn't built, and what makes it worth building is a program run where nothing else gates it, on a desktop. Until then
`silo test` does its part for CI's tests and stays, as CI's alone. The others had no place of their own:

| Was | Went |
|---|---|
| `init` | into `install`: the first install starts `.silo/` |
| `vouch` | under the hood: the editor's commit adds its test runs to the corpus; from a terminal, `run` would |
| `observed` | a script of the repository that keeps the record (`last-run/reach.json`), then `run`'s; `check` reads the record |
| `features`, `features --score`, `history` | worked out from the code, so `util/silo`'s; the scoring was an experiment, and its result is below |
| `remove` | deleting is an edit somebody reviews: the editor's, over lib's `removalOf`. The decision is `status` |
| `restore` | the tombstone is already a `git checkout`, to run as it is |

Decided with the direction: what a command is for. `install` stays, `init` folded into it (the user, 2026-11-25): the
command line keeps Anticipate and Track for a repository worked on outside the editor, though this one has no baseline.
Cut 2026-11-25, and with each what in lib only it used: `features --score`'s `derive.ts`, `history`'s narration (the
sentences, the markdown) and git walk (`gitSnapshots`), `remove`'s report (`removalText`), and `vouch`'s helpers. `remove`
went though nothing else carries out a removal yet (the user: "Cut it anyway"): the editor shows the plan on a way in
(*What … reaches*), a person makes the edit and `silo status` it removed. `observed` is the editor's
`build/reach-record.ts`.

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

Beside them, `.gitignore` (`/local/`) and `.gitattributes` (`*.jsonl merge=union`), which silo seeds and adds to.
`local/` is this machine's, never in git, and nobody's contract: runs kept local, every count behind the evidence
(`local/evidence/`, `Observation`: how often, how strong, the last run), value samples, traces, recorded results, the
editor's reach, coverage and edit history, and its copy of `baseline.json` or `versions.json` until the
repository commits one. `last-run/outcomes.json` and `zero-knowledge.json`, here, are the rewrite's records, not silo's.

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

### Versions, and what a writer keeps (built 2026-11-25)

What's written above is what the code does, and another program can rely on it:

- **A version where a meaning can change** (lib `layout.ts` `VERSIONS`). Each line of `runs` and `vouches` says
  `"version": 1`; `baseline.json` says it once, and each feature's file as `"$version": 2` (2 since 2026-11-29, a file a feature; 1 was one `features.json` of them all, the version a key no feature is named).
  `policy.json` (1), `last-run/reach.json` (3 since 2026-11-27, by statement) and `versions.json` (`"format": 3`) already had one. Evidence and annotations
  name how their spans are made instead (`"key": "bablr1"`). None, in a file from before, is the first. A version changes
  only when a reader of the old one would misread the new; a new field or kind doesn't change it.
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
| Anticipate | What could this package do? | `install` | the capabilities extension's `baseline.ts`, reading packages in its worker | `detect`, `audit`, `slice`; `packages`, `deobfuscate` (unused, see below) | `baseline.json` |
| Track | Has a package started doing something new? | `install`, `check` | the resolver takes nothing under a week old; what grew, where it's imported | `audit`, `install`, `evidence` (`syncPackages`, `settledCaps`, `beyondBaseline`) | `baseline.json`, `versions.json`, `runs/` |
| Remember | What does my program do, what ran, how has it grown? What's been decided about it? | `status`; `run`, as what it leaves | coverage and what went through code, notes, the Margin's kept runs, the ledger's drift in Problems | `evidence`, `runs`, `features`, `graph`, `history`, `ts-analysis`, `typescript`, `git-snapshots`, `annotations`, `traces`, `layout`, `ledger`, `cost`, `observed` | `runs/`, `evidence/`, `features/`, `notes/`, `last-run/` |
| Gate | Should this call happen? Does the code keep to what's decided? Which tests must run? | `check`, `run` (`test`) | the bridge's `decide` (the prompt), the debugger's capability stops | `policy`, `enforce`, `reach`, `select`; util/mcp's broker for MCP tools | `policy.json`, `policy/<user>.json`, `vouches/` |

## What the prototype had, and where it is now

The prototype is `~/Documents/GitHub/silo` (its README is the design doc). Its pieces:

| Prototype | What it did | Now |
|---|---|---|
| `silo <script>` (runner) | Drift check, then bundle the script with a capability broker injected and run it, prompting on any new scope; grants persisted, runs recorded, confidence updated | **No desktop runner.** The decision core is lib `util/silo/enforce/decide.mjs` (used by util/mcp's broker); the editor gates its own runs |
| BERNARD / JUDICIAL | A redline nothing can auto-approve (secrets, `rm`, `eval`, system dirs, unknown hosts), then a pluggable decider (a command, an agent, you) | `enforce/decide.mjs` (`redline`, `judicial`) |
| `silo audit` | Per dependency: the members your code imports, joined with what that slice can reach (tree-shaken, deobfuscated with webcrack ∪ wakaru), diffed against `.silo/baseline.json`; exits 1 on drift | Split: `audit` (the import surface and builtins) is live; the slice is back (`slice`, the baseline's join); deobfuscation (`packages`, `deobfuscate`) is cut off (see question 1) |
| `silo install` (cooldown) | Nothing published in the last week; a breadcrumb for the runner when the lockfile moves | `silo install` (live) |
| CI gate | The audit in CI, as a GitHub Action (`action.yml`) | Not carried over |
| Two static engines | TypeScript's call hierarchy (precise, under-reports) and tree-shaking (over-reports); their disagreement is the blind-spot detector | `detect`/`reach` (pattern-based); the TypeScript reading is in `ts-analysis` for history, not capabilities |
| Confidence | Runs raise it, edits decay it (Wilson lower bound) | `runs.ts` `confidence` |
| Deno backend | Permissions as a stronger box than the in-process broker | Not carried over |
| `review`, `--reviewed`, `--waive`, `accept <ref>`, provenance | Per-function "have you read it", the AI-approval axis | Dropped on purpose (most code is AI-written); lib's `provenance` and `review` were removed (2026-10-14) in lib |
| Fail-loud (`design/fail-loud.md`, designed) | Value invariants: AI code hedges (`?.`, `??`) on values your code guarantees, turning a crash into a silent wrong answer; guard at trust boundaries (the capability seams), let internal invariants fail loudly; invariants learned from recorded runs, human-gated; `waive(value, reason)` as a codified exception | Built in the editor under Remember: runtime evidence (value and branch observations per span, RUNTIME-EVIDENCE.md's second slice) and insights' "what could go" suggestions (its fourth). Its static half leaned on `strictNullChecks`; TypeScript here is relaxed by choice, so runs are the route |

Note the name collisions: the prototype's `accept <ref>` meant "trust everything as of this commit"; a later
`silo accept` (removed) meant "approve a package's pending version". And three things have been called a waiver or an
exception: the prototype's `--waive` (accepted unread), fail-loud's `waive(value, reason)` (suppress one assert), and
today's exceptions (a capability call whose outcome differed from the policy, recorded in the run).

## Modules nobody uses

These are in lib `util/silo`, but nothing in the editor, the command line or the rest of lib imports them:

- **`packages`**: a package's capabilities, from bundling the slice of it you import. It's the only thing that uses
  `deobfuscate`, so that's unused too in effect. Not leftovers: they're the prototype's package analysis, the core of
  Anticipate, cut off when `audit` was ported.
- **`guard`**: a runtime check at a boundary, with a pluggable reaction.

Both came over from the `silo` prototype. (`provenance` and `review`, the AI-approval purpose's, were removed.)

## What doesn't fit (open questions)

1. ~~**The baseline analyzes packages more coarsely than the prototype did.**~~ Half back (2026-11-22): the code's use of a
   package is sliced again — each use's members tree-shaken out of the package's tarball by rolldown and scanned
   (lib `slice.ts` `sliceCaps`, the baseline's `join`), in the editor's package worker and `silo install` alike.
   Carried, with its reason: deobfuscation (`deobfuscate`, `packages`). A package whose calls the scan can't see is still
   caught where it matters, at the call — the gate decides it, and the run's effects keep it — so it waits for a
   package the scan is shown to miss.
2. **There's no gate outside the editor.** Carried (2026-11-22), for the reason it gave: the editor gates its runs (tsval,
   almostnode) and util/mcp gates MCP tools, but nothing gates a program you run from a terminal. The prototype's
   `silo <script>` was that gate (a bundled broker, BERNARD and JUDICIAL); its decision core survived, its runner didn't.
   A `silo run` (tsval with the policy, recording exceptions) waits until the editor, already a browser sandbox and the
   product, isn't the only place code runs that needs one.
3. ~~**Two stores of what code can do.**~~ Answered 2026-11-22: one, `baseline.json`, for what packages can do. What the
   code itself can do isn't stored — it's read off the code when asked (`detect`: the Features and tests view's "can …",
   an unused allow rule's callers) — and what it was seen doing is each run's effects (`runs/`). The static
   `capabilities.json` and the observed rollup `capabilities/<user>.json` went: the first had no writer since the
   reduction, the second no reader. Their gap, the signal they were kept apart for, is asked of the two directly: a
   feature's "… not in its tests' runs", an allow rule no run used.
4. ~~**Two attributions of runs to features.**~~ Decided 2026-11-03: one, the ledger's. A file's features are who declares
   it (lib `ownersOf`, decision 22). `exercise` had no callers left and went. What
   runs and traces show is compared with the declaration, and doesn't stand in for it. That comparison isn't built:
   *Declared against observed*, which is also how sharing gets reassessed, and it needs per-test reach recorded against
   today's tests (`.silo/last-run/reach.json` is `full-editor`'s, whose tests are gone).
5. ~~**Which subcommands belong.**~~ Answered 2026-11-22 as all ten, each having a job; answered again 2026-11-25: a job isn't
   enough (*The files are the interface*).
6. ~~**The leftovers.**~~ Answered 2026-11-22: `packages` and `deobfuscate` stay in lib, unused here, with 1's carrying;
   `guard` has no caller in the editor or silo either, and is lib's to keep or drop.
7. ~~**Tests and purity have no job yet.**~~ Decided 2026-10-24: no fifth job. Choosing which tests a change reaches,
   and deciding purity statically, are Anticipate (the heuristic floor); what runs observed — reach, purity seen — is
   Remember (the runtime ceiling). The jobs at the top say so.

## Design: one silo, two front ends

A design, not a build plan: what silo should be once the command line and the editor are reconciled. Nothing here is
scheduled. Each job is implemented once in lib `util/silo`; the command line and the editor only present it. The prototype's
AI-approval (approve, waive, review, provenance) isn't coming back. Nor is a separate approval step for packages:
everything a person decides lives in their policy.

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

### No `accept`: what replaced "pending"

A newer version that could do more used to be "pending" in the baseline until a person ran `silo accept` (or clicked
Accept in the editor's Exceptions view); meanwhile its new capabilities asked at the call. That was a decision stored in
the facts. Now (built):

1. **The baseline records what grew.** When a package's new version can do more, the baseline takes the new facts at
   once, and notes each capability's origin in the entry's `grew`: `{"net": "2.3.1"}` — "`foo` 2.3.1 added `net`" is a
   fact. What it could do when it was added is `settledCaps`; a grown capability is outside the baseline at the call.
2. **Policy decides what a grown capability does at the call.** By default it asks, as any call outside the baseline
   does. "Always allow" writes your policy (`policy/<user>.json`), which is the approval, reviewed in its commit. A
   project can set the default to deny in its shared contract (for CI, say).
3. **Track reports growth; the run enforces.** `silo install` prints what each upgrade added. Nothing blocks at install:
   the decision comes at the call, when the capability is actually used. In CI, where nothing can ask, `silo run` fails
   on it, so a pull request that needs a new capability needs a policy rule (reviewed in that pull request) to pass.

This removed `silo accept`, the editor's Accept action, and lib's `pending`/`acceptPending`. `silo check`'s half
of it, the runs' calls beyond the baseline, is the run's once `silo run` exists; its ledger half stays. The
rest are replaced by a capability's origin in the baseline, policy rules, and the
run's own failure in CI.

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
- **The join grew from your side.** Your code started using a member that reaches more (`fetchAll`, and with it `net`).
  The prototype counted this as drift too: "is my relationship to this package still the one I approved?"
- **A call the join didn't predict.** A blind spot in the analysis, or a package hiding what it does. It never just
  happens: the gate stops it before it's made and asks (allow, allow always, deny), and the answer is recorded in the
  run as an exception to the policy.
- **The join allows what no run used.** A candidate for a narrower policy (least privilege). In the editor, from its test
  runs: an allow rule none of the runs kept has used is a problem on the rule, with a quick fix that takes it out, and never
  removed by itself (workbench/capability-confirm.ts). Not yet: the same for the baseline's join, or the static half, whether
  the code could still make the call.

What this asks of the design:

1. **The baseline holds the join, not just the package** (built in both front ends). Each `consumer` entry keeps its
   slice's `caps`, and the gate decides a package's call against them (lib `settledReach`: the joins of every spec
   your code imports of it, else the whole package's caps for one it doesn't import itself, and only while the
   baseline's version is the one installed). A slice that can't be built keeps the whole package: the safe side.
2. **A grown capability's origin is a version or your code** (built). The package's `grew` records the version; a
   `consumer` entry's `grew` records the members that brought it in, else the version (`{"net": "fetchAll"}`,
   `{"net": "1.1.0"}`; lib `syncConsumer`), and drops a capability once it's no longer reached. Either way it
   asks until the policy allows it. Nothing grows when the baseline is first made, or for a package just added (trust on
   first use).
3. **The editor computes your usage** (built). It's half the join. The editor reads it off the TypeScript server it
   already runs (the capabilities plugin's `_capabilities.surface`), as code changes, into `consumer`.
4. **Nothing outside the join runs undecided.** A package's call the baseline doesn't cover (none kept, or an entry of
   another version) goes to the policy, and the run records how it went. Where nobody can be asked (a live run, CI), the
   policy decides alone, and what it would ask about is refused.

### The desktop gate: a `--import` preload

`silo run <file>` is Node with silo's preload: `node --import <silo>/preload <file>`, or ambient,
`NODE_OPTIONS="--import <silo>/preload"`, so any Node process (tests, npm scripts, tools) is gated. The prototype built
it (`enforce/preload.mjs`): it overrides `fetch` for net, and uses Node's `module.registerHooks` (22.15+) to swap in
wrapped `node:fs` and `node:child_process` as they load. That runs the real files, without bundling, and catches the
dynamic `import()` and `createRequire` a bundle misses. Two of its parts are in lib already: `enforce/intercept.mjs`
(which builtin method is which capability; it names the preload as one of its bindings) and `enforce/broker.mjs` (the
gate's order: the redline, the grants, the decider, with the prompt left pluggable). The preload binding itself, with
a terminal prompt or failure in CI, is what's missing.

### Where analysis lives when TypeScript 7 arrives

The editor reads code inside tsserver today, through plugins: capabilities (its squiggles, `_capabilities.surface`,
`_types.at`, `_statements`, the canary), history (`_history.read`), and eslint (its engine runs there, borrowing
tsserver's Program, and `_eslint.fixAll` is a tsserver request). TypeScript 7's native language server is Go, speaks
LSP, and loads no JavaScript plugins, so when the editor's TypeScript (pinned through `monaco-vscode-api`; 6.0.3 today)
moves to 7, all of them lose their host — whatever parser they use. We choose when that happens.

What each needs isn't a plugin: a tree of the current text (unsaved edits included), and for some a checker.

| Today in the plugin | Needs |
|---|---|
| capabilities' squiggles, `_capabilities.surface` | the tree |
| `_types.at`, `_statements` | the tree and the checker |
| history's `_history.read` | the tree and the checker's symbols |
| the canary | a `ts` to run tsval with |
| eslint (typescript-eslint) | a classic TypeScript Program (≤ 6) |

eslint will stay on TypeScript 6 long after VS Code is on 7: every lint plugin with type-aware rules is written against
the classic API through typescript-eslint, which doesn't support 7 (TypeScript's own advice is to run 6 beside 7 for
it). So eslint needs a TypeScript 6 of its own, not a borrowed one.

The plan, none of it scheduled:

1. **The readings in lib, behind one seam** (built 2026-10-14). `findReach`, `surfaceOf` and `ts-analysis` take `ts`
   (or a `TsHost`) and run on 6.x and 7.1 alike (`astOf` adapts 7.1's AST module); `_types.at` and `_statements`, once
   written in `ts-plugin.js`, are lib's `typed` (`typesAt`, `typeAtStart`, `statementsOf`). A plugin is a thin adapter,
   and a TypeScript 7 adapter is the other one (`typescript.ts` already is, for history).
2. **Findings published by the extension, not injected into tsserver's diagnostics** (built 2026-10-14). The plugin
   answers `_capabilities.findings`, and the capabilities extension shows them through its own diagnostic collection
   (`findings.ts`; or, later, as LSP middleware), so the plugin only answers requests — the shape the TypeScript 7
   host has.
3. **eslint in a realm of its own, with its own TypeScript 6** (a worker, as the cspell server is): its own language
   service and Program over the workspace, its fix-all its own. It's the plugin with a known destination and the
   hardest to move later. Built 2026-10-14, under almostnode (below). Measured 2026-10-14 (below): moving it as it is costs about 20 MB; giving it types costs a
   Program, from about 90 MB to 550 MB by project, or about 135 MB on a large one if the Program is rooted at the open
   file.

4. **A TypeScript 7 host for capabilities and history.** What replaces `typescriptServerPlugins` and
   `typescript.tsserverRequest` when VS Code adopts 7.1, per Jake Bailey (TypeScript team, 2026-10-14): "you can ask our
   extension for an api connection, and we support lsp middleware proxying". So an extension asks VS Code's TypeScript
   extension for a 7.1 API connection to the server it already runs — the program, checker and current text a plugin
   reads today, through the same API `silo` uses (`./typescript`'s host) — and anything a plugin added to the server's
   answers (diagnostics, hovers) it adds as LSP middleware instead. 7.1's API attaching to a running server
   (`API.fromLSPConnection`, `custom/initializeAPISession`, as the unreleased Playground v2 does) is that connection.
   In the browser this needs the server itself to run there (a `tsc.wasm`, not published yet); on the desktop it's
   there.

1 and 2 are mechanical and make the switch one adapter, over a connection we know we'll get; 3 is measured (below):
cheap to move as it is, a Program's worth to move with types; 4 waits on VS Code shipping 7.1 (and, for the browser
editor, TypeScript 7 in the browser).

#### What a second TypeScript Program costs (measured 2026-10-14)

eslint in the editor doesn't lint with types today, and in fact runs none of typescript-eslint's rules. Its plugin
doesn't load in the browser: through `@typescript-eslint/utils` it imports ESLint's Node API, which reads
`process.hrtime.bigint` as it loads, and the browser's `process` has no `hrtime` (`_eslint.status` says so). The engine
drops the rules of a plugin that didn't load, so the preset's `ts/*` rules — the 13 type-aware ones among them
(`no-floating-promises`, `no-misused-promises`, `naming-convention`, `no-deprecated`, `unbound-method`, …) — report
nothing; nor do `style`, `node`, `test`, `jsdoc` or `eslint-comments`, each failing on a Node gap of its own. Checked in
the editor: a floating promise isn't reported, a `var` beside it is. The desktop's eslint reports both. The tsserver
plugin now hands the engine the server's Program (below), for when the plugin loads.

So the question is what a Program of its own costs, in a worker: TypeScript 5.9 (the editor's built chunk), a Program
over each project's tsconfig, as tsserver opens it, then every file checked, as linting the whole project would. Memory
is the worker's, from `measureUserAgentSpecificMemory` (eager, as the performance suite reads it); the same Program in
Node, file for file, for comparison.

| Project | Files (own) | TypeScript loaded | Program built | Open file checked | Every file checked | Node, every file |
|---|---|---|---|---|---|---|
| the demo | 218 (3) | 20 MB | 69 MB | 86 MB | 86 MB | 125 MB |
| games | 679 (167) | 20 MB | 165 MB | 201 MB | 230 MB | 362 MB |
| lib | 1,473 (112) | 20 MB | 164 MB | 207 MB | 293 MB | 520 MB |
| this editor | 4,361 (1,127) | 20 MB | 362 MB | 451 MB | 552 MB | 1,010 MB |
| this editor, rooted at the open file | 216 | 20 MB | 112 MB | 134 MB | — | — |

For scale: on the demo, CI's performance run has tsserver's semantic server at 180 MB (eslint's engine and the
capabilities plugin included), the syntax server at 109 MB, and the tab at 754 MB; the budgets are 1,000 MB for the
semantic server and 2,200 MB for the tab. A browser Program costs a little over half what Node's does (Chrome compresses
pointers).

What follows from it:

- **Moving eslint as it is costs about 20 MB**: a TypeScript in another realm. The engine and its plugins move out of
  the semantic server, so they aren't added.
- **Type-aware lint, while eslint still runs inside tsserver, costs nothing**: the plugin hands typescript-eslint the
  server's own Program (`parserOptions.programs`, from `getProgram()`; built 2026-10-14, the lint pass only — a fix-all
  pass changes the text the Program holds). It takes effect once typescript-eslint's plugin loads in the browser, which
  needs `process.hrtime` first (lib's `polyfillNode`), and perhaps more after it.
- **Type-aware lint in a realm of its own costs a Program**, beside the TypeScript server's own: about 90 MB on the demo
  and 200 MB on a mid-sized repository, up to 450–550 MB on one this editor's size. Rooted at the open file instead of
  the whole tsconfig, about 135 MB even there, rebuilt as the open file changes. When VS Code moves to TypeScript 7 the
  classic Program in tsserver goes away, so this one is what's left of it rather than a second one.

**Running it under almostnode instead (spike, 2026-10-14).** The bundled engine imitates Node with lib's
`polyfillNode`, and each plugin finds another gap; almostnode is the editor's Node already (dev servers, debug runs,
cspell). Real ESLint with the preset, run under almostnode (in Node, as almostnode's tests run it), on a file with a
floating promise: the same 9 messages Node's ESLint gives, `ts/no-floating-promises` among them (typescript-eslint's
project service, with types, inside almostnode), in 458 ms (Node: 468 ms), 4.5 s the first time with loading.
Getting there fixed almostnode, not the plugins — top-level `await`, live ES module bindings (its ESM→CommonJS
transform is TypeScript's own now), `require()` of a folder, `main` before `module`, and a handful of missing
built-ins (almostnode's README lists them).

**Built (2026-10-14).** The eslint extension's worker (`extensions/eslint/worker.ts`) runs it in the browser: the build
traces a real lint and packs the 252 packages it loads (`lsp/eslint-toolchain.tgz`, 9.8 MB — each package whole, less
maps, type declarations and docs; TypeScript kept to its compiler API and lib files), the worker unpacks them under
almostnode (resolving as Node does, `browserField: false`) and reads the workspace through the workspace runtime, as
tooling reads — never asked about. The extension shows its problems as its own diagnostics (so eslint's `info` is
Information now, not a Warning) and fixes through it. In the editor: ESLint loads in about 4 s, and a floating promise is
reported, with types. The engine bundled into tsserver, its plugin and the preset's build-time extraction are gone. A repository's own
`eslint.config.*` is what it lints with (the preset when there's none, or when it fails to load — said as a problem on
the config): its code runs in the worker, whose network is shut once the toolchain is fetched, over a read-only
workspace; its imports resolve to the toolchain for the packages it carries, the workspace's node_modules for the rest.
Since 2026-10-24 each file's config is the nearest above it, as ESLint 10 finds it (a monorepo's package configs, none
at the root), and ESLint works from the folder `eslint.workingDirectories` gives, read as the desktop server reads it:
listed directories and patterns (the longest holding the file), `auto` (the nearest folder with a package.json,
.eslintignore or config), `location` (the root). The worker keeps an ESLint per working directory.

### Which tests reach what (designed 2026-10-22; the record built 2026-10-23)

Two uses for one record. **Selection:** run the tests a change could break, not all of them. **Features:** a test is a
way in every repository already has, and its file and title name what it's for. That's what the feature layer lacked:
its ways in are a list written for this repository (*Derived history*, below: why it's parked).

A spike (2026-10-22, scripts not kept) measured both. Coverage came from our own instrumentation, never V8's, because
it has to run in the browser. Each module went through almostnode's `frameworks/instrument.ts`, the transformer the
preview dev server uses, and was counted per test:
- **Unit tests:** in a Node load hook standing in for almostnode's compile.
- **Architecture suites:** in an editor built with every pass instrumented, with `previews/page-evidence.ts`'s runtime
  in each realm (the shell, the workbench, the extension host, the LSP workers, the service worker), read by the
  harness around each test.

What it found:
- **Clusters.** Grouping the editor's 140 unit tests by the declarations they reach (581, a top-level name or
  `Class.member`), with no test names as input, mostly gives features. Some span several test files (the event sheet's
  game model across three; durable anchors across four), and 82% of tests land with their own file's majority.
- **Architecture tests.** Each reaches about 340 declarations, most of them ambient: hub traffic, logging, file reads,
  the type loader. Their clusters are weak, and async work one test starts can land in the next.
- **Selection.** Of 258 commits that changed source, unit tests reach the declarations of 98, and both suites together
  of 178. 80 change nothing any test reaches. Selecting every test that was running when a changed declaration ran
  picks a median 49 of 97 architecture tests, and 7 of the 8 suite files for 102 commits. Treating code reached at boot
  or by at least 30% of architecture tests as covered by any session (so it selects only the smoke suite) leaves 82
  commits needing the smoke suite alone and 7 needing all of them.
- **Not checked:** whether a selection would have skipped a test that went on to fail.

The design:
- **It's traces** (built 2026-10-23; editor RUNNING.md, *Tests*). A test is kept as a run is (`traces`' `test`: its
  id, the test file and its titles joined by ` › `, and its outcome), on each file it executed: the top-level
  declarations it ran there, by BABLR span. Keyed by the code's file, it's what selection reads: a diff names files,
  their traces name the tests. A file keeps each test's latest, on the machine that ran it, as runs' traces are (never
  in git: decided 2026-10-26). An edited declaration gets a new id, so selection looks a change up by the base version's ids. (It was to
  be a `tested` evidence kind; traces, by the same declarations as runs, replace it.) Tests run on tsval, in the editor
  (decision 3, decided).
- **Sets, not counters.** A test's reach is written when the set changes, so a run that reaches what it did before
  changes nothing in git. A declaration joins a test's set at once and leaves after N runs in a row without it. The
  count of misses is kept under `local/`. Architecture tests' ambient reach flickers with timing, and this keeps it from
  churning.
- **Outcomes in the run.** A test run's outcomes are its runner's report. Local runs stay local (they're frequent).
  CI's aren't recorded again: they're read from the CI's own history (*Tests by feature*: "A test ledger", built
  2026-10-29). The failures over time are what checking a selection's safety needs.
- **Selecting.** A change's declarations (by the base version's spans) select the tests that reached them. Ambient and
  boot code select the smoke suite. A test with no record runs, with its static import reach as the floor. Ambient is
  relative to a suite's other tests, so it's worked out when read, not kept. So are clusters.
- **Trust.** Once CI gates on selection, a pull request could edit the records so its own tests are skipped. So CI
  selects with the records at the merge base, and counts only CI's own evidence (`evidence/ci/…`).

**Built for CI (2026-10-24), gone with the reduction (2026-11-02).** The editor's architecture workflow ran instrumented,
kept what each test reached in `.silo/evidence/ci/architecture.json` and selected shards by it (its test/selection.mjs).
What CI selects by now is below.

### Tests by feature, in your face (designed 2026-10-29)

The user's direction, 2026-10-29: a first-class view of every test, attributed to its feature, that says when a
feature's tests should run again because you touched its code, and that stops running old tests that have stayed
green. It's silo's, for any repository and any test runner, in both front ends, as the rest of this design is: the
editor is its first user, and the editor's rewrite, where features are declared before they're worked on, the first
to build on it (*Dogfooding in the editor*, at the end).

**What a project gives it.** Four things, each read through an adapter, so nothing assumes one stack:
- **Features**, declared, in the feature ledger (`.silo/features/`, a file a feature, *The feature ledger*): what's been decided
  about each feature, which is what lasts. Declared first, an entry is where a feature starts, before its code: its
  name, what it's for, its status, the code it owns and the tests it claims, so a test belongs to a feature by
  declaration, not by inference. (`.silo/manifest.json`, *The feature manifest*, was an AI-written inventory of this
  repository's features that came to be treated as the lasting record; it moved into the ledger and went, 2026-11-03:
  decision 21.)
- **Tests and their outcomes**: a test is its file and its titles; outcomes come from the runner's own report (TAP,
  JUnit XML, a runner's reporter API), so any runner that reports works.
- **Reach**: what code each test ran, by declaration (a file's top-level name, `Class.member`), with an identity a
  reformat or a comment doesn't change. Each front end measures it with its own instrumentation; the record is the
  same.
- **Changes**: the declarations a diff changed, between a base and HEAD.

**What silo keeps and decides** (lib `util/silo`, pure: records in, answers out):
- **A test ledger, read from the CI's own history** (built 2026-10-29: lib `util/silo/outcomes`). Every run of every
  test: its commit, outcome, attempt (a pass on a retry after a failure is a flake, kept as one), duration and where it
  ran. Nothing is recorded for it: a CI already keeps each run, its attempts and each job's log, and the runner's
  report in a log says how each test came out. A CI adapter reads that history (GitHub Actions' first) and a runner's
  reader the report (node:test's spec reporter first); `standings` answers per test: its last verdict, when it last
  failed, its flakes and its streak. It reaches back as far as the CI keeps logs (GitHub's default: 90 days). It's
  *Which tests reach what*'s "outcomes in the run", and decision 8 (a selection's safety) can be judged from it.
  **And from the test runs kept in git** (the user, 2026-11-28: "tests should produce run entries"): a test file's run
  is a run, so its entry in `runs/<user>.jsonl` carries its tests, each as `<file>#<titles>` (file first: a test is
  told apart by where it is) and how it came out — a file that failed as a whole, not loading, as `<file>#` failing.
  The editor writes it as a test file's run ends; silo's node:test reporter, outside it. `runStandings` answers per
  test from them, whoever ran it and wherever, and they're committed with the work, so the history isn't the CI's
  retention: Features and Tests' Runs column, debug-mcp's `runs_history`. CI's own runs write none (nothing commits
  from CI): its column is still its logs.
- **Selection by test, from reach and the ledger.** A test runs when the change reaches its code, it failed or flaked
  lately, it's new, or nothing has recorded what it reaches. Otherwise it **rests**: skipped, and run again by a
  scheduled full run (weekly; a test rests after 20 green runs in a row) that refreshes every test's reach and
  outcome. Retiring a test outright is a decision with a
  reason, in the feature ledger, as a feature's removal is; a test never retires itself. Ambient code (what nearly every
  test reaches) selects a project's smoke tests, not all of them.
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
- **Unattributed**: tests no feature claims and files no feature owns, counted. With features declared first it's
  empty: code no feature explicitly owns is an error (decision 22).
- **Declared against observed**: a test that declares one feature but whose reach is mostly another's code. That's how
  a boundary drawn in the wrong place shows itself. The editor's `build/reach-record.ts <reach>`, from a folder of each suite's reach
  (`COVERAGE=1` locally, a dispatched architecture run in CI, as artifacts: the admin app and the monaco-vscode-api
  component counted by their own builds, and the API's tests in workerd by `COVERAGE=1 npm test`, its job `api-reach`). By statement, among those few tests ran: by
  file, a session loading nearly everything makes nearly everything look shared (a test's median share of its own features'
  code was 6% by file, 40% by statement, 2026-11-03). Much of what it shows is a dependency (ESLint's tests run almostnode),
  not a mistake: it says, and a person decides.

An editor shows it as a panel, a status bar count ("2 features touched, 1 failing"), a mark on a feature's own code and
an agent tool; the command line as a table and as data for CI. A sketch of it (2026-10-29) was a list: features as
rows, an edit lighting up the ones it reached.

**What has to be true first.** Tests that don't lean on each other. A suite whose tests share one session in order,
some relying on what an earlier one left, breaks when one test inside it rests. So either each test sets up its own
state, or resting works by test file for suites like that and by test for the rest (decision 15).

**Vouches: a local pass CI can take** (the user's idea, 2026-10-29). Tests run as part of committing, and the commit
tells CI they passed. CI decides for itself whether to run them again. It's a deliberate exception to *Trust* above
(CI counts only its own evidence), so it carries its own:
- **What a vouch is.** Made at commit time by whatever commits (an editor's commit flow, or a git pre-commit hook silo
  installs), in `.silo/vouches/<user>.jsonl`, a file per person so collaborators' merge (*Design .silo/ for
  collaborators*). A line per test: its id and outcome, who ran it and when, the runtime and tools it ran on, and the
  declarations it ran, by identity. It holds only while the commit still has every one of them, so code edited after
  the run makes it lapse, with nothing to forge around.
- **What CI does with it.** A selected test runs anyway when it has no current vouch, CI hasn't run it itself within
  the window (a week), it failed or flaked lately in CI's ledger, or it can't run where vouches are made (a
  browser suite, say). Otherwise CI skips it, recorded as vouched by whom and when, so a vouched pass never reads as
  CI's.
- **Audits.** CI runs a few vouched tests anyway, at random, as many as a setting says, which may be none (decision
  17). One CI fails that a vouch said passed stops that person's
  vouches counting for a while, and says so loudly: a local setup that disagrees with CI is a finding.
- **What it doesn't stop.** A vouch forged on purpose: a key in a browser or a laptop isn't one CI can trust. The
  window, the lapse and the audits bound what a wrong one costs, and whose vouches count is a setting (decision 18).
- **Different runtimes.** A pass vouches for the runtime it ran on. When the place vouches are made runs tests
  differently from CI, a vouch counts only for a test whose outcomes have matched across the two before, or CI runs on
  the same runtime (decision 19).

**How a project's CI uses it.** Any CI, not one vendor's: a step asks silo which tests to run for the change, runs them
with the project's own runner, and hands the report back for the ledger; committing the shared records is the CI's
own glue (decision 20).

**Built** (2026-11-22): the selection and the vouch are lib `util/silo/select` (pure: a test's id is its file and titles;
a vouch's reach the digests of the fingerprints of the declarations it reached, `./graph`, so it lapses when one
changes). `silo test
--files <globs> --run <runner>` is the CI step: it selects from the change since `--base` (the push's `before`; none
runs everything), the vouches and the workflow's own runs, runs the runner on the files selected with silo's node:test
reporter beside its own, and reads each test's outcomes back from earlier runs' logs. (`silo vouch`, which ran tests in
Node and vouched for the passes, was cut 2026-11-25: the editor's commit vouches.) Reach is static for now: what a test's file reaches in the declaration
graph, dynamic imports followed (a test reaches all of a module it loads), so a test runs for any change to code it
could run. The editor vouches too (2026-11-22): each passing tsval test, held to every file of the program's it ran (its own
included) by its contents' git id — not by declaration: the editor's TypeScript and CI's (7, in Node) needn't
fingerprint alike, while a git id is the same anywhere — kept in `.silo/local/vouches.jsonl` until the next commit
carries them in the committer's `.silo/vouches/<user>.jsonl`; CI takes one for a test whose tsval vouch it has since passed itself
(`agreedOn`, decision 19). Its commit runs first what hasn't run (decision 12, 2026-11-22): the touched tests, those
whose last run is older than a file it ran, each file's run vouching as any does; one that asks for a capability, or
isn't reached in two minutes, is left to CI, and the commit says what ran and how it came out (the Source Control view's
message, the commit button's, `git_commit`'s `tests`). The terminal's `git commit` doesn't, as `--no-verify` wouldn't.
A dependency's upgrade lapses a vouch (2026-11-22): the editor's holds each package its run loaded by that package's
installed package.json, whose bytes change with its version. CI reads it back as a file, by git id. A test is held to what ran as its modules loaded too, before any test (a constant it reads, whose file runs
nothing in its window), as well as what ran in its own window. And CI selects by each test's reach from a run, finer
than its file's static reach (`ranReach`, 2026-11-22): the files of its latest editor vouch that still held of the
code at the push's base (the base's vouches read too, a vouches file keeping only each test's latest), and the push's
changes by file as well as by declaration. Code a test didn't run can't change how it comes out unless a file it ran
changes, and then it's touched; a vouch that didn't hold at the base says nothing, and static reach stands in. The run
was tsval's, so a path only Node takes isn't in it: the weekly full run is what catches that. A
test that rests isn't in a run's log, and CI's runs are read back only so far (20), so each run carries every test's
standing as its selection found it (`silo:standing`, a line a test) and the next goes on from the latest: until
2026-11-24 a resting test's passes left the window as it rested, so it rested one run and ran again (22225a82: 14 of
224 run; every push after it, all). A run whose job failed before its tests is neither a pass nor a break.

**Would it fail if its subject broke** (built 2026-11-23, the editor's front end: RUNNING.md, *What a file's tests notice
broken*). A test that stays green may be guarding or may not look. The editor breaks what a file's tests ran, a
statement at a time (skipped, as if deleted, by tsval: no file is written), and keeps, per statement, which tests failed
for it; a test that noticed none of those tried is listed as a drop candidate, decided as a feature's removal is. The command
line has none yet: a mutant there is a file rewritten under the runner.

The editor's in-editor specs aren't selected by reach (measured 2026-11-22, the specs' reach from a dispatched
coverage run at eef840c4, replayed over the 52 commits after it): every spec boots the whole workbench, so each has run
the top of every module it loads, and a change to the editor's code reaches all of them — by file, 33 of the 52 commits
needed all 25 traced specs even with reach as fresh as the commit before, and with the reach as recorded, all 52; by
line, at best no better. What does pay is what the suites are made of: the architecture workflow runs only for a change
to it (`paths`; 17 of the 52 changed none), and weekly for what changes upstream.

**What no run reached** (built 2026-11-28, the editor's `tests.affected`, `runs_affected`'s `by`). Reach selects by
what tests ran, so a change to code no test ran selected nothing, which a full run was the only safe answer to. Now that
code's tests come from what's known without running it, in order: the tests that ran what imports it, or the test files
that do (an import, `import()`, `require`, `new URL`, a workspace package's name and its exports), past importers no test
ran either; a test that names it or what imports it by path (one that starts it as a program: a harness, a reporter, a
build script); its package's tests (any that ran a file in it, and its own), or the package around it. A package's
manifest, tsconfig or vite config takes its package's; the repository's own, every test. Replayed over the 80 commits
before 9ec68429 by file, against `.silo/last-run/reach.json` (`node --import tsx build/selection-replay.ts` in
packages/editor): 20 ran everything; now none does, the median commit running 13 of 2,135 tests and the largest 417 (the
editor's starter, by its package). A workflow is not code here: what CI does with a change is its own. The editor builds
what imports what only when a change needs it and keeps it until a code file or manifest changes: on this repository's
2,291 code files, in a harness editor, 1.5 s the first time, 0.5 s again after an edit (each file's text kept), nothing
once built (`editor.workbench.test-runs.statics`).

**Dogfooding in the editor.** The editor is where this is tried first, and what it already has maps onto it:
- **Reach** is its traces: tests run on tsval's `node:test` in the editor, and their reach is BABLR span ids, kept per
  file (`.silo/local/traces`).
- **Agents** have it already in part: `runs_affected` (the tests a change reaches, stale or not) and `runs_tests`
  (results as data); the agent tool above is their successor.
- **Vouches** would be made by its commit flow, as its git engine already shares runs at commit time (`shareRuns`,
  current by span id: `currentIn`).
- **Its runtime gap** is decision 19's case: the editor runs tests on tsval, CI runs the unit tests on Node.
- **Its tours** are the suites that lean on each other (the calc selection test on the tests run before it, the
  features tests on selection's).
- **Its suite is rebuilt** (2026-11-02): the old tests go with the reduction, and each feature's come back written
  again, declared, and independent, so the editor is a project with declared tests from the start rather than
  attributed ones. The old suite's last run is kept as what each feature was held to.

### Purity: decided statically, checked by runs (designed 2026-10-22; built 2026-10-24–25)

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

The I/O half is `reach`'s already (fs, net, exec, env); the rest goes beside it in lib's analysis, behind the
TypeScript seam. Static verdicts are recomputed, not kept: they say nothing the code doesn't.

Runs check it. tsval can observe purity, because it makes every assignment: it can tag what a call allocates and record
a write that escapes it, an effect, or a nondeterministic read. instrument.ts sees statements and values, not writes, so
code that runs in previews and the architecture suites gets the static verdict only. Observed purity is another
evidence kind at function spans, sharing the same files, merges and fading:
`{"kind":"purity","span":…,"calls":…,"impure":{"write":…,"effect":…,"nondeterministic":…},"first":{"kind":"write","at":…}}`.
Runs add three things:
- **Answers for unknowns.**
- **Counterexamples.** A write from a function judged pure means an assumption broke, which is a finding.
- **Confidence.** Phrased as insights' suggestions are: "seen 4,000 times, never impure", not "pure".

**Measured (2026-10-24).** A prototype of the check above (TypeScript 5.9's checker; the table of built-ins; the
fixpoint over the call graph; about 450 lines, 5 s), run over this repository's TypeScript outside tests and vendored
code: 484 files, 4,929 functions (functions, methods, accessors, constructors, and arrows bound to a name; a nested
function counted as part of the one around it).

| Verdict | With what it calls | Its own body alone |
|---|---|---|
| pure | 1,086 (22.0%) | 1,434 (29.1%) |
| pure-if | 30 (0.6%) | 34 (0.7%) |
| reads-state | 258 (5.2%) | 362 (7.3%) |
| mutates-args | 23 (0.5%) | 62 (1.3%) |
| unknown | 987 (20.0%) | 1,182 (24.0%) |
| effectful | 2,545 (51.6%) | 1,855 (37.6%) |

- **Why unknown.** Of the 1,182 functions unknown from their own body: 532 (45%) only because of dynamic dispatch — a
  call through an interface or a function-typed value (789 functions make one; which code runs isn't known statically),
  through `any` (564: TypeScript here isn't strict), or `call`/`apply`/`bind`; 379 (32%) only because of an external
  package (`@brianjenkins94/util` 347 functions, 95 of them unknown for it alone; TypeScript's API 171; hono 100;
  preact 77); the rest, built-ins the table doesn't name yet (`PromiseLike.then`, `Event.preventDefault`, …) and
  overloads. 112 more are unknown only through what they call.
- **Why effectful.** The host for 1,154 (the DOM, VS Code's API, Node's fs and process, `console`, timers); a write
  outside the function for about 1,000 (a module's variable or Map, `this` outside a constructor, a reference it was
  handed); a nondeterministic read for 190 (`Date.now()`, `Math.random()`, `crypto.randomUUID()`).
- **By package.** The libraries come out purest: editor-api 30.5% pure, almostnode 28.4%, admin 35.6%; the editor's
  glue to VS Code and the DOM 21.8% pure and 56.5% effectful; bablr-language-ts 83.8% unknown (its calls go into
  BABLR through untyped values).
- **What sampling caught.** Reading samples of each verdict found three ways the first cut called a function purer than
  it is, each fixed conservatively: a write through a local holding what a call returned (an alias: `const parent =
  this.getNode(…); parent.children.delete(…)`) is now a write outside unless the local was made there; a name read as
  a property access's base (`init?.workspaceFolder`, `location.href`) is now seen; a module's `const` holding a Map, an
  array or an object reads as state. What's left approximate: getters and Proxies (assumed absent, as above), a nested
  function's effects counted whether or not it's called, and a call through a value the checker resolves to its
  declared type only.

**Built (2026-10-24, on the go).** The check is lib's `purity.ts` (`purityReader(ts, program)`, lazy: a function's
verdict reads only what it reaches; one destructuring fix beyond the measurement's — a destructured parameter is an
argument, a destructured local a part of something handed over), measured again from it: 21.7% pure, 52.3% effectful,
19.7% unknown. The editor shows each top-level function's verdict on its card in the Margin (the capabilities plugin's
`_statements`). Runs observe it: tsval's `escapes` tells each write a call makes outside itself, the debug worker sends
each function's first with the file's coverage (`impure`), and a function judged pure that a run saw write outside is
flagged on its card — "judged pure, but wrote n (line 3)": an assumption broken, a getter's effect, say.

**Built (2026-10-25): purity from runs.** tsval tells, for each call on the stack, four kinds (`EscapeEvent.kind`): a
`write` outside it; an `effect` (a timer set, and what the embedder watches and tells: the debug worker's console, each
gated call made, refused or stood in for, a package's call through its own `fs`); a `nondeterministic` read (`Date.now()`,
`new Date()`, `Math.random()`, `performance.now()`, `crypto`'s, seeded under the event loop yet not the same from one
real run to the next); and `unwatched`, a call into a host function that's neither one of ECMAScript's built-ins nor
watched (a package's, almostnode's `path`), which could have been any of them. It counts each function's calls
(`called`), and its writers table grew Reflect's, a typed array's and a Date's setters. The debug worker reports each
function that ran (`functions`: calls, and how many were impure each way, the first impurity), at the range the static
check judges (a function bound to a name by its declaration), and a recorded run's are folded into the evidence files
as the `purity` kind (lib evidence.ts `foldPurity`; the example above, with `unwatched` and `unseen` beside them), at
the span standing for the function, fading as the others do. The card reads it summed over every user's and
environment's runs (the workbench's `editor.evidence.purity`, read anew as evidence is written): "unknown · seen 1,000
times, never impure"; "never impure where runs could see" when a call went into unwatched code; "seen impure: wrote
total"; and, judged pure, "judged pure, but runs saw it …". Only recorded runs count — Run, F5, a test file's run — as
for coverage: a save's live run keeps no evidence (they're many, and nobody chose them). Not seen: a write inside a
package's own code to what the program handed it is behind `unwatched`; a RegExp's `lastIndex`; a getter on a host
object.

Its data-flow sibling `determinedValues` (2026-10-24: a static floor for sharing a run's values from a run that read)
went with shared traces on 2026-10-26: traces stay on the machine that ran them, so there's nothing to make safe.

**Go** (recommended; NEXT.md's decision i — taken). Four functions in five get a definite verdict statically, and the fifth is
mostly what runs are for: dynamic dispatch, where tsval sees which code ran; and external packages, where a table per
package (Node's `path` and `url` already are one) or reading our own packages' sources (95 functions unknown only for
`@brianjenkins94/util`) closes much of it. The check is cheap, and its errors run toward unknown and effectful, not
toward a wrong "pure", once aliasing is handled as above — which is what memoizing or replaying a call needs. Build it
as above, the table and the three fixes included; runs add the unknowns' answers and the counterexamples.

### Derived history: features, reach, what runs say (built 2026-10-12; the feature layer parked)

Commits are a poor record of change: they happen when tooling needs one (a push, CI, a deploy), so their messages become
noise, and keeping a useful history takes discipline. Here **history is derived from what the code is and does, never
written**, deterministically: fixed rules over computed facts, no model. Commits keep only their mechanical jobs
(checkpoint, transport, CI trigger); nothing depends on their ids or messages, so it survives rebase, squash and
force-push.

Three layers, each a pure function of the code's snapshots and the runs against it:

1. **Spans**, with an identity that follows them through moves and reformatting (BABLR; editor RUNTIME-EVIDENCE.md,
   *Durable annotations on spans*). Snapshots are git commits, or the editor's edit bursts.
2. **Features**: a way in (a command, view, setting, button, terminal command, URL parameter, agent tool, hub request or
   subscription, a core module) plus the code it reaches. Introduced when its way in appears, changed when code it
   reaches changes semantically, exercised when a run reaches it, removed when its way in goes.
3. **The story**: fixed sentences grouped by feature ("Added command *Rules: New Rule*", "Renamed setting
   `tsval.liveRuns` → `run.liveRuns`", "Tried the TestController coverage UI: added Oct 1, removed Oct 3"). Cut
   2026-11-25 with `silo history`, which nothing else read; the events it told from are still `history.ts`'s.

**The first replay** (2026-10-12): 706 first-parent commits in 12 seconds, each file version parsed once and cached by
blob, no commit message read; its timeline wasn't kept. Oct 5–11's 116 commits became
89 sentences by area; 33 groups of "tried and removed" told this repo's experiments, which no commit message lists
(Preflight, comment annotations, the TestController coverage UI, the running status bar, Run with Inputs); the
`packages/vscode` → `packages/editor` rename read as "Moved 111 features".

Built since:
- **Reach** (`graph.ts`): a declaration graph — top-level declarations, imports and module bodies, each with an AST
  fingerprint so formatting isn't a change; edges are the names a declaration's code uses, imports resolved through
  re-exports and the program's own packages' `exports`. A feature's roots are the names its registration uses (a local
  of the registering function counts as what it's made from); a module body runs what it imports; workers' top-level
  listeners and hub names built at run time are ways in too. Each snapshot walks changed declarations (not merely moved
  ones) back to the features reaching them (`changed … via reach (file#name)`); one reaching five or more features is
  told once ("Changed `createArchReporter`, which 26 features use"). Silent commits over the history went from 457 to
  335 of ~720. Still to do: a call graph inside a declaration (using any name in a function reaches all of it).
- **TypeScript 7 reads the code**, behind one seam (`graph.ts`'s `DeclarationGraph` and `Analyzer`): one compiler for a
  whole replay, each snapshot a filesystem layer over the last, nothing checked out; the checker says what a name is.
  It found 2,362 feature changes to oxc's 2,081 (oxc is gone since 2026-10-14). Its one blind spot: a method reached
  through an interface-typed object resolves to the interface's member (the API has no "find implementations").
- **Live from edits** (`extensions/history`): its tsserver plugin reads the program the in-browser TypeScript server
  holds, unsaved edits included (`ts-analysis.ts`, `_history.read`), replays it on each pause and tells the History
  output channel what changed. **Nothing derived from edits is kept** (decided 2026-10-12): once you commit, the commit
  tells it; tries undone before any commit leave no trace.

Where: lib's `util/silo` — `features.ts`, `graph.ts`, `history.ts`, `ts-analysis.ts`, and in Node `typescript.ts`;
the editor's `extensions/history`. The command line's `silo features` and `silo history` were cut 2026-11-25.

Not built: a feature's status and drift (the ledger, below); a history view by feature in place of the commit list;
the derived sentences as the message of whatever commit the tooling needs.

**Why it's parked: ways in beyond this repo.** A feature is a way in matched against a hand-written list of shapes
(`features.ts`) that's this repo's — VS Code's APIs, the hub, MCP tools, buttons — and a shape it doesn't know reads
as a removal (the terminal commands that moved to `command.ts` files show as "tried and removed"). Everything above it
inherits that gap. Three layers would carry it further: what every package declares (`exports`, `bin`, `scripts`);
presets switched on by dependencies (`vscode`, `@modelcontextprotocol/sdk`, `express`/`hono`, `commander`,
`react-router`); a repo's own shapes declared rather than coded (`{ "facet": "hub request", "call": "serve", "name": 1 }`).
Tests are a fourth: a way in every repository has, named by what it's for — built as features from tests
(`test-features.ts`, the editor's Features view: editor RUNNING.md, *Tests*). Also open: **names** (code says `installLiveValues`, people say "live values"; manifests' labels
help); **what counts as one feature** (features with the same reach are probably one). Prior art: Jujutsu (a change
keeps its id across rewrites), Unison (history per definition), Smalltalk's changes log and ENVY, xit.

### The feature ledger: code keeps its place, or goes (designed 2026-10-12; step 1 built 2026-10-23)

**Built (step 1):** the ledger (`ledger.ts`, then `.silo/features.json`; a file a feature since 2026-11-29), `silo status`, and in the editor Set Status… on a
feature of the Features view; `silo check` reports the checks that need no reach as warnings — stopped but present,
removed but documented (a removed entry's id or paths in a `.md`), experiment expired, stale entry, and dead ends (a
command or view declared and never registered, a setting whose name its code never quotes). This repository's ledger
holds its standing decisions (Run with Inputs removed; derived history, the compiled tier and the capability engine
parked); its first check found one dead end, `eslint.workingDirectories` — not dead but half-honored then (ESLint
linted from the workspace root, its default), and honored since 2026-10-24. Since 2026-10-25 every check is an error
(each was quiet here): `silo check` exits 1 on drift and runs in CI's lint job, and the editor shows the same drift in
Problems, on the file of the feature it's about (the History extension, which reads the ways in). On GitHub, main's
ruleset (26500207, in GitHub's settings) needs `silo / silo check` on a pull request; admins bypass it, so direct pushes
and the editor's commit flow go on, and `cd` doesn't deploy after a red `ci`.

Code is easy to add and hard to remove: removing takes an argument, keeping takes none, so a codebase built fast keeps
everything it tried. A cleanup audit of this repo found almost nothing dead. The weight was code whose reason had lapsed
while nothing in the repo knew it: the capability engine, paused on Oct 2, still loading at boot and still changing on
Oct 10; Run with Inputs, removed (9482074) and still described in a doc. Each decision lived in a chat, so nothing could
check the code against it.

The ledger flips the default: **a feature keeps its place by having a current reason, a decision or evidence that it's
used; deleting it is priced, cheap and recorded.** Deterministic, like `features` and `history`: fixed rules over
computed facts, no model. It's Remember (what was decided) and Gate (the checks in CI).

- **The ledger:** `.silo/features/`, shared, a file a feature (`layout.ts` `featurePath`: its name as a file name, and
  the name inside; 2026-11-29, after a third of a month's commits touched the one file it was, the user: "at least in
  concept i liked backlog.md"), so a feature's history is its file's and two decisions about two features never touch
  the same file. A file that isn't a decision, one not where its name says, or a name in two files is drift
  (`ledgerFileDrift`). Decisions only, not an inventory: a feature it doesn't
  name is kept by evidence alone. Statuses `active` (with a reason), `experiment` (with an `until`), `parked`,
  `stopped`, `removed` (a tombstone: where it went, why, and the command that restores it). An entry names a feature
  key (`command|tsval.explore`) or a name with `paths`; most code worth deciding about is reached from a way in rather
  than being one, so `paths` is first-class. `silo status <entry> <status> "<why>"`, or one click in the editor. A
  declared feature's fields too (2026-11-19): `--what`, `--docs`, and `--paths`, `--ways`, `--tests` in place of its own
  or, with `--add`, added after them (each once); an entry there keeps its status and why when they're left out, so a new way in is
  `silo status "<feature>" --ways "<key>" --add`.
- **Drift (`silo check`):** stopped but present; parked but running (reached at boot) or changing (`history` says so
  since it was parked); experiment expired; removed but still named in a `.md`; dead ends (a button with no handler, a
  declared command nobody registers, a setting nobody reads); reached only by tests; an entry matching nothing (with
  `history`'s rename as the proposed key). Each finding names both ways out, change the code or the decision. Warnings
  first, errors one at a time once each is quiet here.
- **Prices:** what deleting a feature frees, the code only its entry reaches (what it dominates in the import graph,
  later the call graph): lines, files, bytes per realm, and on request measured boot and memory with it stubbed out.
  Shown on drift findings, and a pull request that removes code.
- **Leases:** an `active` entry kept `until` a date asks again once it's passed (`lease expired`). What turned on
  evidence of use, a way in that's **dormant** because CI's runs loaded its files and never ran its code, was built
  2026-10-25 and taken out 2026-11-25 with its weekly deletion pull request (the user; its marks in the editor went
  2026-11-04): it read `.silo/evidence/ci/architecture.json`, which the reduction stopped making, so for three weeks it listed nothing.
  A feature's own test, failing when the feature's broken, says more.
- **Areas** (2026-11-29; the user: "An area each"): one level above features, declared as each entry's `area` and held
  to coverage, since features relate by the code their tests run (lib `observed.ts` `areaReach`, `ledger.ts`
  `declaredDrift`). From the last run's reach (`.silo/last-run/reach.json`, by statement), a feature's tests count the
  statements they ran that the tests of at most 3% of features ran (`FEATURE_RARE`: what nearly everyone's tests run, a
  session's boot or the runtime under it, says nothing), by the area of the feature whose `paths` hold them. `no area`:
  once any feature has one, one without. `misplaced`: one whose tests ran more of another area's code than its own's,
  judged only from 20 such statements (`FEW_TO_PLACE`) and only when the record holds some of its own code. A
  hierarchy declared, not inferred, as decision 22 has ownership, and verified, so it can't drift unseen. The first
  areas came from grouping the editor's features by that coverage (16, from the old manifest's 26: accounts, the API's
  protection and the admin app are one area, as are Git and Changes, and the runtime and previews; 121 of 157 features
  judged by their tests, none misplaced). Moving one feature moves its neighbours: their tests run its code.
- **Work** (2026-11-29; the user: "features are the unit, derive the rest"): what's to do, derived rather than written
  down beside the code (lib `work.ts`). Something to build is a feature like any other, in the ledger with status
  `planned`: its `what`, `why` and `area`, the paths and ways in it'll have, and its `tests`, which are what done means.
  Its code isn't there yet, so it isn't held to stale entry, missing path, gone way in or empty feature; once active,
  it is. A planned feature is not started (nothing it names is there), under way (some of it is), or built (each test it
  names is there and every test in them passed in its latest run, `.silo/runs/`), and built while still planned is
  drift (`planned but built`: the ledger is behind). A decision only a person can make is a question in the `open` of the feature it's about, shown as
  a decision on it. The rest of the work is what's already found: a live feature's
  failing tests, an active one untested, and every check's finding, on the feature it's about or, about none, the
  repository's. Parked features are listed with why, not worked. `silo check` says it in a line (`Work: 1 failing,
  2 planned (1 under way, 1 not started), 3 findings; 2 parked.`, the whole of it under `--json`'s `work`); the editor's
  **Work** view (`Silo: Show Work`, workbench/work-view.tsx) shows it by feature, its findings read back from silo's
  problems in Problems, a feature opening at its ledger entry and its tests run from there; agents read the same
  through `work_list` (`silo.work`). This replaced tasks, a file each under `.silo/tasks/` (built and dropped the same
  day): each said again what the ledger and the runs already said, tied to them by one name and some test ids (the
  user: "i feel like i've fallen into your trap again where you just use the code that was already written rather
  than address the problem we're facing"). Not derived yet: the API's queue, and performance budgets measured over in
  CI; and a planned feature's done is only as exact as its tests (one whose test passes before it's built reads built).
- **Budgets:** bytes per realm beside the performance suite's; raising one is a line in the diff. Built 2026-10-25 (the
  editor's test/performance.mjs, `scriptKB.<realm>` in performance-budgets.json): the script each realm loaded by the
  time it's idle, decoded, from each frame's and worker's resource timing — the shell, the workbench, the extension
  host, TypeScript's servers, ESLint, cSpell held to budgets about a tenth over what they were, warning past 5% over
  the last green run.
- **Removal:** what only the entry reaches, its package manifests' entries and the tombstone, and the docs that name it
  (lib `removalOf`), as a change for review; the tombstone's restore is a checkout.
- **Agents:** replacing an approach removes the old one in the same change; an experiment starts with an entry, so it
  expires by default.
- **In the editor:** drift in Problems; the work by feature in the Work view.

Where it lives: lib's `util/silo` (`ledger.ts` for the file, the drift rules, a removal's plan; `cost.ts` for prices —
not `reach.ts`, which is capability reach); `silo status` and `silo check` here, `check` in CI's `silo` job.

Build order, each step useful alone: (1) the ledger and the checks that need no reach; (2) prices per area from the
import graph; (3) realm budgets; (4) leases; (5) `remove` and `restore`; (6) the agent rules and the weekly run.

**Built (steps 2–6, 2026-10-25):**
- **Prices** (lib `cost.ts`): by the declaration graph, what's reachable from every way in with an entry and not
  without it — its declarations, the files that are nothing but those, their bytes and lines; code no way in reaches
  isn't priced. Since 2026-11-25 what another feature owns, and what that reaches, isn't this one's to free: 62 of the
  editor's features would have taken 298 files of others' with them (the API's routes aren't ways in). `silo check` puts each drift finding's price beside it, and `--prices` lists every entry's (here: the
  parked derived history frees 478 lines in 4 files; the capability engine 44 lines).
- **Realm budgets**: above, in the editor's performance suite.
- **Leases** (lib `ledger.ts`, drift's `lease expired`): above.
- **A removal's plan** (lib `ledger.ts` `removalOf`; `silo remove` and `silo restore`, which carried it out, were cut
  2026-11-25): the files only the entry reaches and, since 2026-11-25, its files that aren't code (a workflow, a page;
  never a package.json or a migration) that nothing staying names; its manifests without its way in (lib `features.ts`
  `withoutWayIn`: a command with its menus and keybindings, a view, a setting); the ledger with its tombstone (`restore`:
  a checkout of the files from the commit before); and what's left by hand — its code in files it shares, where its way
  in is registered, the docs that name it. `nothing` when it can take out nothing on its own. The editor shows it on a
  way in (*What … reaches*).
- **Agents**: CLAUDE.md's *Features* (replacing an approach removes the old one; an experiment starts with an entry).

Open: **off isn't stopped** (a flag off by default ships but doesn't run: its own status, checked by "never reached");
**restoring across a move** (a tombstone's paths mapped through the moves `history` detects); **what counts as one
feature** (often "a path set people name", not a way in).

### In another repository's CI

`.github/workflows/silo.yml` is `silo check` as a reusable workflow, failing on drift and on code no feature owns:

```json
"silo": { "uses": "brianjenkins94/editor/.github/workflows/silo.yml@main" }
```

It installs silo's published tarball; a ledger declaring no features passes, so a repository can adopt it first and declare
later. This repository calls it with its own source (`command`), so a change to silo is checked by itself.

### The feature manifest: every feature, named (2026-10-26)

**Gone, 2026-11-03** (decision 21): its entries moved into the ledger (their area in the `why`), and `.silo/manifest.json`
and lib's `manifest.ts` went. Its checks are the ledger's (`declaredDrift`), a repository declaring no features has none
of them, and a removal takes what it takes out of the other features declaring it. Below is how it was written and
measured, which is still what a derivation is held to.

The ledger says what's been decided about a feature. Nothing yet said which features there are: `features` finds the ways
in (368 here), not what they add up to. `.silo/manifest.json` is that list. It names each feature, by area, and says what
it does in a sentence. It also says what the feature is: the ways in it owns, by `features`' keys, and its own files
when no way in leads to it (an HTTP route, a library's export, a published component, a link's hash). For now it's
written by hand. Agents wrote the first one from the code and the docs: 136 features in 26 areas, each of the 368 ways
in owned once.

`silo check` keeps it current, and fails, as the ledger's drift does, on:
- a way in no feature owns: new code goes into the feature it serves, in the same change (CLAUDE.md, *Features*);
- a key a feature owns that no way in has (it went, moved or was renamed);
- a key two features own;
- a path that isn't there;
- a feature that owns nothing.

A repository without a manifest has none of these checks. A removal's plan (`removalOf`) takes what it removes out of
it: the key out of its feature, and the files it deletes out of its paths. A feature left owning nothing goes
too, so the removal passes its own check once what it leaves by hand is done.

**Written by hand isn't the goal.** The goal is a manifest derived from the code alone, knowing nothing about the
repository beforehand. Until a derivation can produce one, the manifest is what it's measured against: which of its
features the derivation finds whole, which it splits, and which it merges. Candidate inputs are features from tests'
clusters, reach, and manifests' labels for names. What the finder misses shows here as features with only paths. There
are 49 of them, mostly where it has no shape to look for:
- the API's HTTP routes (sign-in, accounts, the admin app's pages, operations: 22);
- libraries' exports (tsval, the hub, editor-api, almostnode, BABLR, debug-mcp: 15);
- the theme and its published components (6);
- CI's workflows (3);
- in the editor, the spell checker, `node --test` in the debugger and the game generator, which register nothing it
  knows.

**Scored (2026-10-26): what the code alone gets.** `silo features --score` (cut 2026-11-25, with `derive.ts`) grouped the ways in five ways and scored
each grouping against the manifest's 87 features that own ways in (lib `util/silo/derive.ts`, `scoreGrouping` in
`manifest.ts`). A feature comes out *whole* (one group, nothing else in it), *split* (several groups), *merged* (a group
shared with another feature) or both. Precision and recall are B-cubed: how much of a way in's group is its feature, and
how much of its feature is in its group.

| Derivation | Groups | Whole | Split | Merged | Both | Precision | Recall | F |
|---|---|---|---|---|---|---|---|---|
| by file (a baseline) | 106 | 15 | 8 | 23 | 41 | 0.67 | 0.52 | 0.58 |
| by folder (a baseline) | 40 | 8 | 0 | 47 | 32 | 0.33 | 0.68 | 0.45 |
| by reach | 187 | 13 | 16 | 19 | 39 | 0.80 | 0.39 | 0.52 |
| by file, linked by subjects | 88 | 15 | 7 | 26 | 39 | 0.58 | 0.62 | 0.60 |
| subject links alone | 330 | 25 | 50 | 0 | 12 | 0.97 | 0.25 | 0.40 |
| by CI's tests (120 of 368 placed) | 20 | 0 | 0 | 25 | 18 | 0.35 | 0.13 | 0.18 |

Little beats the file that registers a way in. What that says:
- **Reach is precise and splits.** The reach of a way in rarely crosses into another feature (0.80), but one feature's
  ways in reach different code: a command, its view and its setting share a feature, not declarations. And 141 of the
  368 reach nothing of their own: their handlers are written inline, where they're registered. Its two parameters
  barely matter (F 0.50–0.55 over ambient 3–40%, join 0.2–0.7).
- **CI's tests can't tell features apart** (the row was taken out 2026-11-25, its record gone since 2026-11-02). The architecture suites share a boot: 207 declarations are ambient, the 112
  tests make 34 clusters, and two thirds of the ways in overlap none of them. Unit tests' traces would do better (the
  2026-10-22 spike, *Which tests reach what*), and they stay on the machine that ran them.
- **The joins missing are across realms.** Against the manifest's 26 areas instead, every derivation is more precise
  (0.83 by file, 0.89 by reach) and recall halves: the groups are pieces of one feature, rarely of two. What's missing
  is the link between the pieces, and the largest part is the hub: 139 of the ways in are hub requests and
  subscriptions, only 40 in a file of one feature. An agent tool in one realm and the request it makes, served in
  another, are joined only by a subject string.
- **Subjects are edges, when they're near.** A hub way in joined to the ways in whose registration quotes its subject
  (`linkedBySubjects`) is almost never wrong (0.97 alone) and lifts the file grouping to 0.60, the only derivation
  above the baseline. But only 36 of the 101 literal subjects are quoted in a registration; 49 are quoted only in
  declarations, and those mislead: a catalog of subjects (the editor's declared architecture model named 40) and composition
  roots (the shell's `Shell` quotes 8) join features that aren't one. Followed through what a registration names, the
  links are 85% right one by one and chain file groups together (F 0.55–0.57); as reach, a shared subject node is one
  declaration among many and moves nothing (0.51–0.52).
- **Tried, no better** (in a scratch spike, not kept): file groups joined by reach (F 0.55–0.59); grouping by an id's
  namespace (`notes.`, `margin.`: 0.56); placing a core module where it's defined and a hub subject with the code that
  calls it (0.58).

**As a tree, not a level (spike, not kept).** One flat grouping counts a right answer at another level as wrong, so the
spike kept each derivation's whole merge tree, from single ways in up, and asked whether each feature is a branch of
it (its best branch's F1). Of the 63 features with two or more ways in:

| Tree | Clean branches | Mean best F1 | Areas: mean best F1 |
|---|---|---|---|
| files (one level) | 10 | 0.67 | 0.59 |
| folders | 13 | 0.68 | 0.71 |
| files, then joined by reach | 10 | 0.67 | 0.63 |
| files, then joined at random | 10 | 0.67 | 0.60 |
| ways in joined by reach | 4 | 0.58 | 0.48 |
| ways in joined at random | 0 | 0.41 | 0.34 |

Above the file, reach joins nothing a random join wouldn't. Below it, reach has signal (0.58 against 0.41 at random),
but less than the file. Of the 50 features that aren't clean branches of the folder tree, 38 are bigger than their best
branch: split, not merged. That's the layout. Folders here are realms (shell, app, workbench, workers, previews), and 30
of the 63 features span two realms or more, up to five (*Runtime evidence kept in git*). A tree over the code's own
structure can't hold a feature that crosses it. Features and realms are two axes, and the edges between realms are what
the declaration graph doesn't have.

**Which code is a feature's: from runs (spike, not kept).** Grouping ways in is judgment, which the manifest gives;
the code each feature owns needn't be. Static reach from the manifest's ways in gives 30% of the 4,279 declarations one
feature and 16% several, and 54% none. CI's statement-level reach (the architecture suites' `reach-*` artifacts) was
tried on Previews. For each of a feature's tests: the statements whose counts rose during it (boot comes before a
session's first test, so it's left out already), less what rose in half its session's tests, lifted to the
declarations they're in. Previews' runs give an owner to 155 of the 845 declarations no feature reaches in the
instrumented files. Three findings:
- **A test isn't a feature.** About a third of what the runs give (the service worker's routing, almostnode's dev
  server, the `npm` and `vite` commands) is Previews'. The rest is what the tests also do: the architecture view
  watching, the capability baseline after an install, the margin's runs, ESLint on an opened file.
- **Runs barely confirm static reach** (Preview windows 25 of 78, In-browser dev server 29 of 105, Capability prompts 0
  of 27). A hub way in's static roots are its hub client, not its handler. And its handler is inside a large install
  function: `installShellPreview` is 29k characters, three quarters of `shell-preview.ts`, and one declaration with one
  owner. Ownership by top-level declaration is too coarse; the statements are already finer.
- **Coverage gaps:** the preview page's own taps aren't instrumented, and Preview DevTools and Preview CPU profiles
  have no test, so a run can't give their code an owner.

**Built (2026-10-26): what registers a feature is its code too.** Most of the code no feature reached wasn't
handlers. It was setup: `activate` calls `registerParseStatus`, which holds the `registerCommand`, and a way in reaches
what its handler uses, never the function that registers it. So a feature now owns the declaration each of its
registrations is written in, and what that declaration's own code reaches, and every declaration in its `paths`
(`codeOwners`, lib `manifest.ts`). And a
handler's code is its way's alone: the analyzer leaves what a registration's handler uses out of the declaration around
it (lib `ts-analysis.ts`), so an `install…` that registers many features leads to its setup, not into all of theirs.
`silo features --score` showed the result:

| Who owns it | Before | Setup owned, handlers not split | Both |
|---|---|---|---|
| one feature | 1,294 (30%) | 866 (20%) | 1,189 (28%) |
| 2 to 5 (shared) | 543 (13%) | 524 (12%) | 629 (15%) |
| more than 5 (ambient) | 124 (3%) | 1,170 (27%) | 742 (17%) |
| none | 2,318 (54%) | 1,719 (40%) | 1,719 (40%) |

Without the split, a composition root's ways in reach everything it registers, and a quarter of the code goes ambient.
In the editor's own realms (extensions, workbench, shell, app, previews, workers, shared), the unowned halve: 695 of
1,684 declarations to 341. Of the code that ran in Previews' tests, the share with an owner goes from about 60% to
about 90%. Most of what was left unowned was the finder's blind spots, the path-only features' code: the API's routes
(372), almostnode's shims (278), tsval (109), the admin app (91). Counting a feature's `paths` as its code takes the
unowned from 40% to 11% (one feature 38%, shared 31%, ambient 21%); what's left is mostly tsval's own source, the
editor's build and a few extensions' helpers. Which owner the runs and the reach agree on is still low, because the tests drive more
than their feature: a prompt's test drives the Rules view too.

Next, if this goes on: give the path-only features their files (their `paths`, which say what no way in reaches), and
per-way-in runs where reach still can't follow (hub subjects, commands by string). Also homes for what composition roots
register (`workbench-entry.tsx` registers 14 features, `main.tsx` 7, the shell 8), and per-test reach from unit tests. Two
cautions about the measure:
- the manifest is an agent's judgment, not ground truth, and its granularity is one choice of several: `silo`'s eight
  subcommands are eight features here, and could as well be one;
- tuning a derivation on this one repository is fitting it to the answer, so a derivation's parameters are kept few and
  fixed.

**In the editor: the features map** (a side bar of its own, core's: packages/editor/workbench/features-map.ts, drawn
from History's reading, extensions/history/features.ts). The program as its features, the way WinDirStat draws a disk,
in the Insights monitor's cards: a card per area, largest first, with its share of the program's code; in it, a block
per feature, sized by the code it owns (`codeOwners`; code several features own split between them, so the blocks add up
to the program, and what no feature owns has a card of its own), and a legend of them in their blocks' colors. A
block's tooltip says what the feature does, its files, how much of its code is its alone, its tests and how many fail.
Clicking a block or its name focuses on the feature, and the rest of the workspace steps back: its files get a dot in
the Explorer, open editors dim the code it doesn't own, and the status bar names it (a click opens the map); clicking
it again shows every feature. Focus on a Feature… and Set Feature Status… are in the Command Palette; the latter writes
a feature's decision into the ledger, by its name and the files of the code only it owns. `history.features` answers
the same as data: each feature, its tests (those whose traces ran code of its that isn't ambient), and each declaration
with the features that own it. It took over from Insights' features from tests (2026-10-23), which grouped the tests
themselves (packages/editor/RUNNING.md, *Tests*). Tried first, and dropped: a tree of features (too much digging to see
anything), and a treemap of every declaration by folder (it showed files, not features). Not built: a way to give
unowned code a feature from the map; a pane of the open file's features.

**No tests (2026-11-25; the user).** An active declared feature that names no tests fails `silo check` (`no tests`), unless
its `why` says why it has none (`no tests: …`): *Plug an interpreter into Run* was broken for three weeks with its entry
active. The reason is in `why`, not a field of its own, so `silo status` writes it. An experiment or a parked one isn't held
to it, and naming a test doesn't show that it fails when the feature's broken. `untested`, in the command line.

Where: lib `util/silo/ledger.ts` (`declaredFeatures`, `declaredDrift`, `withoutRemoved`), read by `silo check`.
`derive.ts`, which scored derivations, went with `silo features --score` (2026-11-25). Not built: declared features' drift in the
editor's Problems (only CI's `silo check` reports it).

### Decided

- **Analysis: wanted, in both front ends.** Both sides of each dependency and their join, checked against the runs, as
  in "Each dependency, seen four ways". Both front ends now record your usage (the import surface); the join is
  what's left.
- **TypeScript reads the code, everywhere; no oxc.** The editor reads it off its TypeScript server's tree; `silo`
  bundles TypeScript 7.1 (the beta, pinned, until 7.1 is stable) and reads every project with it, whatever the
  project has (no tsconfig: TypeScript's defaults). lib's readings take `ts` as a parameter, so the same code runs on
  6.x and 7.1 (`astOf` adapts 7.1's AST module).
- **Deobfuscation: later.** It joins the one analysis, in both front ends, when it comes.
- **The desktop gate is the `--import` preload**, above.
- **`guard` is not gating.** It's a runtime type check at a boundary (a value against its declared type), reacting
  through a pluggable handler (record and keep going, throw, or hand to a broker): the runtime target for
  type-generated asserts, fail-loud's type-derived half. It belongs with fail-loud, under Remember, not with the gate.
  It stays in lib as the runtime piece; the editor builds out the asserts that call it (inserted by tsval's and the
  preview dev server's transforms, shown with the runtime evidence). No subcommand: nothing about it is typed. Later,
  the desktop preload could insert the same asserts as files load (its load hook can transform source), without a new
  command.

### Decisions to make

(The questions above, "What doesn't fit", are otherwise answered by this design, except 7.)

From tests and purity (both above):

1. ~~**Which job they are.**~~ Decided 2026-10-24: Anticipate and Remember, no fifth ("What doesn't fit", 7).
2. ~~**How CI's evidence gets into git.**~~ Decided 2026-10-24: a commit by CI when its reach sets change (rare once
   they settle), marked so it doesn't start CI again — history stays the committed `.silo/`; not git notes.
3. ~~**What runs the unit tests.**~~ Decided 2026-10-23: tsval, in the editor first (`node --test` in its terminal, on
   its own node:test: editor RUNNING.md, *Tests*); silo's command line later through tsval's host, the one `silo run`
   needs. The same span ids as runs, and the only way tests can observe purity. The cost is speed (an interpreter);
   packages run natively.
4. ~~**The architecture suites' shared session.**~~ Decided 2026-10-24: accepted — one test's async work landing in
   the next is why ambient code (below) selects the smoke suite rather than the tests that happened to see it.
5. ~~**The ambient line.**~~ Decided 2026-10-24: 30% of a suite's tests, one setting, tuned from what selection misses.
6. **Size.** Architecture tests reach about 340 declarations each: across 97 tests, tens of thousands of `tested`
   entries in the evidence files. Accepted until selection runs in CI and has numbers.
7. ~~**Test identity.**~~ Decided 2026-10-24: its file and full title; a renamed test records again on its next run.
8. **A selection's safety**, which needs the failure history first: judged once selection has run in CI a while. The
   history is readable now (lib `util/silo/outcomes`, from CI's own runs).
9. ~~**A subcommand, or not.**~~ Decided 2026-10-24: neither — selection isn't the silo command line's; it's the
   editor's (on a save) and CI's. Reopened by decision 20 (2026-11-20): CI's half is a subcommand.
10. ~~**How much purity static analysis decides.**~~ Measured 2026-10-24 (*Purity*, above): 80% of functions get a
    definite verdict, 22% of them pure; the unknown 20% are mostly dynamic dispatch and external packages.

From *Tests by feature* (above), for the rewrite:

11. ~~**The primary view.**~~ Decided 2026-10-29: the list, features as rows with their tests under them, touched
    ones first.
12. ~~**A touched feature's tests.**~~ Decided 2026-10-29: they run in the background when they can (tests may be too
    heavy to run on every save), and whatever hasn't run by then runs before the commit, in the commit flow that makes
    the vouches. The button stays, for running them by hand.
13. ~~**What counts as a feature's tests.**~~ Decided 2026-10-29: in the rewrite, everything is declared: a feature's
    tests are the ones it declares. The editor's suite is rebuilt rather than ported (2026-11-02): each feature's tests
    are written again as it's reintroduced, declared in its entry, and checked against what its old tests reached
    (packages/editor/ARCHITECTURE.md, *The rewrite, in place*). In the meantime, here, tests are attributed as best they
    can be (by the code their reach runs), and shown as attributed rather than declared.
14. ~~**Resting.**~~ Decided 2026-10-29: a test rests after 20 green runs in a row; the full run is weekly. A test never
    retires on its own.
15. ~~**Tests that lean on each other.**~~ Decided 2026-11-20: a test that sets up its own state rests on its own; a
    suite whose tests share a session rests as a whole file, so no repository has to rewrite its tests first. The
    editor's rebuilt suite is written the first way.
16. ~~**A vouch's window.**~~ Decided 2026-10-29: 7 days. CI runs a vouched test itself when it hasn't in a week.
17. ~~**The audit rate.**~~ Decided 2026-11-20: a setting, and zero is allowed. Audits aren't where the effort goes:
    knowing which code warrants which tests is, made better continually (reach, selection), so a vouched test that
    still needs running is selected for what changed rather than sampled.
18. ~~**Whose vouches count.**~~ Decided 2026-11-20: anyone who can push.
19. ~~**Different runtimes.**~~ Decided 2026-11-20: a vouch counts on the other runtime only for a test whose outcomes
    have matched on both before (the editor's case: tsval where vouches are made, Node in CI); CI isn't made to run
    tsval for it.
20. ~~**CI's entry point.**~~ Decided 2026-11-20: a silo subcommand any CI calls, which asks which tests a change needs
    and takes the runner's report back (reopening decision 9). Which runner's report first (decided 2026-11-22):
    node:test's — `silo test` runs the runner with silo's node:test reporter beside its own, a line a test with its file
    (src/reporter.mjs), and the next run reads them back from the CI's log; nothing is committed from CI.
21. ~~**What a declared feature's ledger entry holds.**~~ Decided 2026-11-02: what the manifest held — `what` (what it's
    for), `docs`, `paths` (the code it owns), `ways` (its ways in) — and the `tests` it owns, beside the decision's
    `status`, `why` and `since`. The ledger becomes the source of truth: `silo check` errors on any drift between it and
    the code, and the manifest goes once its entries have moved (they have: 2026-11-03).
22. ~~**Code no feature owns.**~~ Decided 2026-11-02: an error. Code a feature doesn't explicitly own — by its ledger
    entry, not inferred from reach or tests — fails `silo check`, in CI and in the editor's Problems; a test's file is
    code too. Runs and coverage are how code shared between features is found (2026-11-02): code that more than one
    feature's runs and tests reach is shown as shared, to be made a feature of its own or split, so a declaration
    that names one owner is checked against what runs show. Everything: once a repository's ledger declares a feature,
    every code file is held to an owner, tests, scripts and vendored code among them (2026-11-03: `.silo/owned.json`,
    which rolled this out a folder at a time, went when the editor's files were all attributed). One owner per file is
    where it starts, not a rule (user, 2026-11-03), and several owners are allowed if and only if real coverage shows
    them (user, 2026-11-22): a file in several features' `paths` is `owned twice` unless the last run's reach shows each
    one's tests running it. The editor's `build/reach-record.ts <reach>` keeps what it reads in `.silo/last-run/reach.json` (each test, and
    each file with the tests that ran any of it), committed, which `silo check` and the editor's Problems hold the ledger
    to; reach from static analysis doesn't count. No allowance for code not yet declared: the editor's
    rebuild reduces to a declared core first and reintroduces features one at a time (packages/editor/ARCHITECTURE.md,
    *The rewrite, in place*), so the check holds from the start. The grain, decided 2026-11-02: by file, through a
    feature's `paths`; runs, tests and traces give continuous coverage beside it — what each feature's code is seen
    doing, and where that disagrees with the declaration.

