# Runtime evidence

The editor learns what your program actually does by running it: which code ran and how often, where the time went,
the values that passed through, whether the types held, which branches were taken, which capabilities it used. It keeps
that evidence in git beside the code, attached to stable spans rather than lines, and turns it into help you can act on.

```ts
world.onWin?.();
```

> Across the last 41 runs on two machines, `world.onWin` was a function every time it was reached (1,206 times), never
> `undefined`. **Quick fix: remove the `?.`**

This lays out the model every kind of evidence shares, where it lives and how it surfaces. What one run shows beside its
code, as it runs, is *Live values*, below. Live runs aren't recorded: they're the editor's, as you type.

## The model

A run is evidence about one version of the code in one environment. Each run has an envelope that says whose (the user,
as git knows them), where (a coarse environment class plus a machine name you choose; nothing identifying the hardware),
what (the commit, plus the blob sha of each file the run touched, so a run on uncommitted code is pinned exactly), its
outcome, and one id from start to end, the core registry's. It lists each package whose code it ran, by
`name@version` with its integrity when the lockfile has it, so "did anyone run a version later found compromised?" is a
question the committed runs answer (silo's `queryRuns({ package })`). A package's own `fs`, `child_process` and `fetch`
calls are decided at the call and counted among the run's effects as that package's (ARCHITECTURE.md, *Capabilities*).

**An observation** is a kind, a span, and a summary that stays the same size however many runs feed it. Five kinds are
kept: `reached` (how often a statement ran), `value` (what passed through: type tags, nullish count), `branch` (how
often each arm was taken), `purity` (a function's calls, and how many wrote outside it, made an effect, read the clock
or random numbers, or went into code a run can't see into: packages/silo/README.md, *Purity*) and `time` (*Time*,
below). `type` (the declared type against the observed values) is computed when it's shown, never stored. `capability`
(which scope a call site exercised) and `error` (throws and rejections at a span) have room in the model and aren't
kept. A new kind is new lines with the same envelope and the same span key; nothing about the store changes.

Evidence is captured inside the runtimes, which only the editor's core can reach, and when a run ends the registry,
which alone knows when every run ends, hands the whole record to silo to write. tsval sees everything exactly;
almostnode's services and a preview's pages run real JavaScript, so they're instrumented as the dev server serves their
modules (*Third slice*), with the same span ids. Determinism is what makes "across all runs" a claim worth acting on: a
lockstep game replays the same inputs to the same values, so evidence from a replay counts as much as a live run.
Every surface is an extension on VS Code's public API, so it could read a repository's evidence on the desktop too.

## Recency

The code changes constantly, so evidence has to fade.

- **Editing a span gives it a new id.** A span's id is a hash of its node type and its content, ignoring whitespace and
  comments. Edit a statement and its evidence no longer attaches; the statements you didn't touch keep theirs. Every
  enclosing span changes too: edit one line and its function's evidence starts over, as nothing carries it across.
- **Each run weighs less as newer runs arrive.** Every counter is stored decayed: on each run of its target,
  `w = w × 2^(−1/H) + new`, with a half-life `H` of 20 runs. One multiply per update, a fixed-size summary, and no raw
  history needed to know what recent runs said.

A suggestion that edits your code needs a strict claim, not just a weighted one: "remove the `?.`" fires only if the
span was reached in enough recent runs and was never nullish since the span last changed. The decayed weight decides
how confident the hover sounds; the strict count decides whether a quick fix appears.

## Storage in git

Evidence is committed beside the code, so it travels with the repo, shows in review and survives a fresh clone. The
layout is silo's (lib `util/silo/layout.ts`): runs in `.silo/runs/<user>.jsonl`, an envelope a line; evidence in
`.silo/evidence/<user>/<env>/<file>.jsonl`, a line per (span, kind), a file per source file; `.silo/local/` (raw
profiles, value samples, every run's trace, the counts) stays on the machine.

**What's committed is what was seen, not how often** (the user, 2026-11-26: "Stable lines"; a rerun that rewrote every
line it reached, each with the last run's id and weights, was the reason). A committed line says that a statement ran
or didn't, a value's types and whether one was nullish, a branch's arms taken, a function's kinds of impurity, and the
runs it rests on as a floor (1, 3, 10, 30, 100); lib `stableOf`. So a run that behaves as the ones before changes no
line in git, and one that doesn't is the diff: an arm taken for the first time, a new type, a statement that stopped
running, a floor crossed. Every count, weight and run behind it is the machine's, at
`.silo/local/evidence/<user>/<env>/<file>.jsonl`; time isn't committed. The editor reads this machine's counts, and
everyone else's committed lines as coarse evidence (the hover says "in 10+ runs").

**A committed line claims what its counts back once they pass a bar** (the user, 2026-11-26: "contribute local
evidence when it becomes high confidence"; lib `claimOf`, `CLAIM_BAR`): `neverRan`, `neverNullish`, `onlyArm` or `pure`,
each since the span's code last changed, once this machine has 30 runs of it and 100 tries in them (values seen, a
branch's times, a function's calls; a statement's runs, strictly counted as `tried`, since faded runs top out near 29).
A run that breaks it takes it away. The bar is stricter than a quick fix on one's own counts (3 runs, 10 tries) because
others act on a claim without seeing what's behind it: 100 tries never contradicted is at most 1 in 33. Someone else's
editor offers the quick fix on a claim alone, and not when any committed line contradicts it.

**What changed since the last commit** (extensions/insights/changes.ts): since a committed line is what was seen, one
that changed is behavior that changed. Problems says it on the code: a statement that runs now, a value nullish now or
of a new type, an arm taken now, a function impure in a new way (util's `stableChanges`, each partition's lines at HEAD
against the working tree's). Not said: what stopped, since a span's counts are strict while its code is the same, and
the recency that would tell it is the machine's.

The files the editor makes for a project — `versions.json` (the versions it pins) and `baseline.json` (the dependency
baseline) — are the repository's at `.silo/` once it has committed them, and in `.silo/local/` until then (editor-api's
git.ts `keptAt`), so loading a repository doesn't put them in its next commit; one an earlier editor left untracked
moves to `.silo/local/` as the workspace opens (git-engine.ts `includeSilo`). `.silo/local/` is kept out of git by
`.git/info/exclude`, and `.silo/`'s own `.gitignore` and `.gitattributes` go into a commit only with something else
under `.silo/`: a repository the editor merely loaded gets nothing of `.silo/` in its commits.

- **Conflict-free by partition.** Each user and environment writes only its own files, partitioned by environment
  because timings only compare within one. One user on two branches does touch the same files; with one sorted line per
  span, `merge=union` keeps both sides, and the reader folds a span's duplicates to the one last reported.
- **Bounded size.** Summaries don't grow with run count, and only spans that produced evidence get a line.
- **Diffs a reviewer can read**, a file per source file.

## Second slice: values, branches and types

What went through code, which way it went, and whether the types held, beside whether it ran.

### What a run observes

tsval's `observe` option is called at a few chosen sites, not at every expression, and the debug worker sums what it
reports while the run goes on (site-sums.ts). Nothing is kept per event. `a?.b`, `a?.()` and `a ?? b` sum the `value` of
`a` (seen, nullish, type tags); `if`, `?:`, `&&` and `||` a `branch` (how often each arm ran); a parameter and a
`return` their `value`. It all travels in the run's one end-of-run report, `sites` beside `statements`.

A **type tag** is what a value was at runtime: a primitive's type, `function`, `array`, or an object's class name (`Map`,
`Player`; `object` for a plain one), at most 8 a site, the rest `other`. Tagging never runs a getter.

### What's committed

- **Strict counts for quick fixes.** `seen`, `nullish`, `tags` and `arms` count since the span last changed and are
  never faded; the span's id changes with its code, so these reset by themselves. `w` and `runs` fade, and say how
  recent and how strong the evidence is.
- **No values in git.** Strings can be tokens, emails or anything else. A few distinct primitives per site (for "this
  was only ever `"left"` or `"right"`") are kept in `.silo/local/samples/` on the machine that saw them.
- **Declared types aren't stored.** They're the code's: "did the types hold" is computed when it's shown, from
  TypeScript's type for the range (`_types.at`, History's tsserver plugin, which holds the project's real checker; tsval's
  own checker knows only its one file, and the BABLR worker never loads TypeScript). Observed types don't feed
  TypeScript.
- **Exact spans only.** A site is recorded under the BABLR span whose range is exactly the site's node, or not at all.
  The fallback statements use (pickAnchor's nearest enclosing span) would pool unrelated sites into one line.

### The typed strategy

Two facts help an annotation re-place itself when shape alone is ambiguous: what TypeScript says a span's type is, and
which types actually went through it. A `SpanRef` can record both (`inferred`, `observed`). `typed` (lib
`util/silo/annotations.ts`) is a re-scorer, not a finder: it takes the same-shape strategy's candidates, lifts one
whose inferred type matches and whose observed tags overlap, lowers one whose types disagree, and so can turn an
*uncertain* match into a *re-placed* one or push a wrong one below `askAt`. It never finds a span the shape didn't;
`any` and `unknown` say nothing. Its weights came from reasoning and one case. The editor doesn't give it these signals
yet (*Durable annotations on spans*).

## Third slice: previews, under HMR

A preview runs as real JavaScript in the browser, and it can stay open for hours while modules are swapped underneath
it. Its evidence is the same kinds, at the same sites, in the same files.

**Capture: a TypeScript transformer in the dev server.** The preview's dev server is almostnode's, not Vite: it compiles
each workspace module (`.ts`, `.tsx`, `.jsx`, and `.js`/`.mjs` sent through the same compile when instrumenting) with
`ts.transpileModule`. Instrumenting is a `before` transformer in that compile (frameworks/instrument.ts). It works on the
original source's syntax tree, so every range it records is in the original file's lines and the emitted source map
stays right; no source maps need composing. Its sites are tsval's, and a differential test runs the same programs in
both and expects the same evidence (test/preview-instrument.test.mjs). **Parameters with a default or a pattern aren't
observed**, in either (P8): a transform can't see the argument a default replaced (arrow functions have no
`arguments`), and evidence from tsval, which does see it, must mean the same thing.

**Counting: a page runtime that outlives hot updates** (previews/page-evidence.ts). It's page-global, keyed by file and
version (the source's git blob oid), so a module re-imported after an edit counts into its new version, and one
re-imported unchanged counts on into its old one. A module's own scope would lose its counts on every update.

**Reporting: often, and before the page goes.** Each page reports what it has counted since it loaded, as totals rather
than increments, so a lost report costs nothing: every 10 seconds while something changed, on each hot update, on
`pagehide`, and when its server's run ends (`evidence.flush`: its windows may stay open). A report goes by
`postMessage` to the shell's window its preview is in, which passes it on (previews/page-script.ts). The core records a
server's run a few seconds after it ends, so those last reports count, and the dev server keeps a stopped server's
versions until another starts on its port.

**Recording: core folds a preview run like any other.** A report carries the page's port, and core finds the run there,
so the page never needs to know a run id.

- **A page that goes is a run.** Every run is recorded as it ends, whatever it observed (the user, 2026-11-28: "all runs
  should record"), and a preview's page that goes while its server runs — reloaded, navigated, its window closed — is a
  run of its own (`<server's title> (<path>)`, runtime `preview`, from its load to its going), its counts leaving the
  server's. What's still open when the server stops is the server's run. A page still open when the editor itself goes
  is lost.
- **Versions, then spans.** Core keeps each page's latest totals per (file, version) until the run ends, then maps each
  version's ranges to spans through BABLR, adds up what every page and version saw under each span, and folds each file
  once. Code an HMR edit didn't touch has the same span ids in every version, so its counts add up; edited code has new
  ids, and its old counts stay with the old spans and fade. The envelope's `files` has the last version of each file,
  `versions` every oid that ran.
- **Past versions' sources.** Mapping a version's ranges needs that version's text, which the file may no longer have:
  the dev server keeps each version it instrumented, by blob oid, for as long as it runs (`preview.version`).
- **Fast Refresh keeps state across an edit**, so new code can see values old code made. They still went through the new
  code, so they count.

**Cost.** Wrappers run on the app's hot paths, and a game's frame budget is tight. test/preview-instrument-cost.mjs times
a game-like hot loop in pure JavaScript, the worst case: `coverage` ×1.4, `full` ×2.9 (the page runtime counts in typed
arrays, with a fast path for a site's usual kind, and `typeTag` reads a prototype's class once). An app that spends its
frames in the DOM or a canvas pays less. `silo.evidence.previews` (`full`, `coverage`, `off`) scales it back; `full` is
the default, and a preview with a tight frame budget drops to `coverage`.

## The editor's own, in the editor

The editor is a program like any other, and its own code has evidence (the user, 2026-11-27: "we should be able to
instrument editor in editor and get coverage/run information in doing so"). Every build counts statements (the user,
2026-11-28: "this is something i expect it to do and record even"; build/coverage.ts, `COVERAGE=0` not to): code not
run in tsval is at least recorded, so what nothing ran, neither tests nor use, is what's left to delete, and what use
ran and no test does, a test owed. Served with `COVERAGE=full`, every realm's modules are instrumented as a preview's
page is — statements, values, branches, returns — each versioned by its source's git blob, and each realm loads
previews/editor-evidence.ts once, page-evidence's recorder, answering the coverage channel.

- **Driven by a test.** When a spec in the editor releases the editor it drove, the preview windows ask that editor's
  realms for their evidence and keep it as a run ("The editor, driven by a test").
- **As used** (shell/own-evidence.ts): every ten minutes and whenever its page is hidden, the editor keeps what its
  realms did since the last keep as a run, "This editor, as used": only statements that ran and sites that saw
  something, so a stretch it sat idle isn't a run in which its code didn't run (it would earn `neverRan` for nothing),
  and what a test drove isn't counted again; it waits while a test drives an editor.
- **Only on the version that ran.** The workbench takes each module's source from the workspace only where its blob
  matches what ran, so evidence never lands on a different version of a file; with any other repository open, nothing
  is kept (`evidence.ours`).

Counting costs, against a plain dev server: memory +4%, a 1000-file load +5%, each realm's script 9–39% more. Keeping
costs BABLR's parse of each file version the first time (a first keep of 510 files, some 20 minutes); a version parsed
before is read back in milliseconds (*Durable annotations on spans*).

## What nothing ran

What tests ran and what runs did, together, say where code may go (the user, 2026-11-27: "use information that we
ambiently accrue from usage of our own code to help us identify where code can be removed/improved"). History: What
Nothing Ran… (extensions/history/unrun.ts) takes every top-level declaration History's reading of the program has (a
type's isn't code), and for each asks the tests' reach (`.silo/last-run/reach.json`, by statement: for a function or a
class its body, since its own line runs as its module loads), what runs did (the evidence kept here, placed in the file
as it is, the editor's own use included), and the declaration graph (what names it, directly or through its file's
import). What no test ran falls in four groups: nothing calls it and nothing ran it, to remove; exported and nothing
here names it or ran it, for what's outside the program to vouch for (an extension's `activate`, a config's default);
other code calls it and nothing ran it, to look into; a run here ran it and no test does, to test. A finding is a lead,
not a verdict: runs only cover the paths they took, and the record is of the commit it was made at.

## Fourth slice: what could go, in purple, across inputs

The point of running a program many times: what none of the runs needed is code that could go
(extensions/insights/fixes.ts).

- **Purple is the evidence's color**: a wavy underline for an operator that could go, a tint for code that never ran.
  Each is a Hint diagnostic too, with a fix; nothing is applied for you. Coverage has no line background, so a line that
  never ran isn't red and purple at once.
- **On the code, not in a view.** A list somewhere else is somewhere nobody looks (the user, 2026-11-06, of the old
  panels), and VS Code's Problems view doesn't list hints; raising them to Information would put VS Code's own squiggle
  under the purple.
- **Never isn't proof.** Each message says how rare it could still be, by the rule of three: with none in n tries, at
  most 3/n of the time, 95% sure ("at most 1 in 4, 95% sure"), or too few tries yet under six. The purple grows
  stronger with the tries (under 30, under 300, more). The thresholds are `silo.evidence.minRuns` (3) and `minSeen`
  (10). Evidence covers only the paths runs took: "never nullish" can hold for every path that ran and not for one that
  didn't.
- **Runs take inputs.** A rule gives `process.argv` (RUNNING.md, *Rules*), one set a program. What none of a program's
  runs reached is what turns purple.

## Time

Where a preview's time went is evidence like the rest, kept with the run, and shown on the code (the user, 2026-11-09:
a list of hotspots in a pop-up, and a notification when a page ran slow, were surfaces nobody uses). The Profile button
in a preview window's title bar samples its page for 5 seconds (shell/preview-profile.ts). Each of the app's frames is
moved through its module's source map to the line it's written on and placed in the innermost function BABLR's parse
has around it (a frame names a function by where its parameters start), and each function's own time, its time with
what it called, and its direct callers and callees by name are folded into the file's evidence on that function's span
(workbench/profile-times.ts; silo's `time` observation, `foldTimes`). BABLR rather than TypeScript: it already keys the
evidence, and a cold TypeScript server could take a minute to answer. Folded as each profile is taken, so it's on the
code at once: each profile is one in the fading, its own time the faded weight beside how long the profiles sampled,
so its share is the one over the other; a function a later profile didn't sample only fades.

On the code (extensions/insights/times.ts): each function says at the end of its line its share of the time profiled
and its own time a profile (`38% · 1.7 s`), its head is tinted warmer at 10%, 25% and 50%, and the hover adds its time
with what it called, who called it and what it called. Times depend on the machine: the evidence is per environment
(`silo.machine`), and what's shown is every environment's folded together. Raw profiles stay local. Not yet: a
function's time against the last profile before a change (*+40% since a2e5e6d8*), and recording a span of your
choosing rather than 5 seconds.

## Durable annotations on spans

One way for anything attached to code — evidence, notes, a dismissed suggestion, a call site's decision — to stay
attached as the code moves and changes, and one way to handle losing its place: the user re-places or dismisses it.
There's one annotation type (the user, 2026-09-17, when inline comment notes went: "no reason for multiple annotation
types").

BABLR's `spanAnchors` ids are content-addressed: a span keeps its id when code around it moves or changes, even into
another file, and gets a new one when it's edited itself. `reidentify` (bablr-language-ts identity.ts) maps nodes from
an older version of a file onto the current one; `pickAnchor` turns a range into the span that best stands for it.
BABLR is the key for everything (notes, evidence, the hover, the hints, live values) by choice, with its costs: a file
its grammar doesn't take gets no evidence and no notes, a first parse is slow, and an id with an ordinal (`#n`) shifts
when the same code turns up earlier in its file.

| | Observed | Authored |
|---|---|---|
| Examples | coverage, timings, values, capability calls seen | notes, dismissed suggestions, call-site decisions |
| Where it comes from | runs, many times over | a person, once |
| When its place is lost | it fades: new runs make new evidence | it's kept, and the user re-places or dismisses it |

Observed annotations carry only a span id. Authored ones must never vanish silently, so they carry enough to be found
again:

```json
{ "span": "9f3a…c2", "key": "bablr1", "file": "src/world.ts",
  "baseline": { "blob": "3b18e5…", "start": 412, "end": 431 },
  "shape": { "type": "CallExpression", "atoms": ["world", ".", "onWin", "?.", "(", ")"] },
  "context": { "before": "51c0…9a", "after": "e2d4…07" } }
```

`baseline` is the file's git blob when the span was last placed and its offsets there; `shape` its node type and tokens
(trivia left out); `context` the ids of its neighbours, which usually survive an edit to the span itself.

**Finding its place.** Matching is kept apart from deciding. *Strategies* are pure functions scoring candidates 0–1,
tried in a listed order, stopping at a certain match:

1. **Same span** — its id is in the file's spans (1).
2. **Moved** — its id is in another file's spans; the files looked in are those differing from HEAD (0.95).
3. **Re-identified** — from its baseline in git's objects, follow the node through BABLR's structural diff (`follow`).
   The diff compares a container by type alone, so it survives edits inside it, and a call replaced by another call is
   "the same" too: 0.6 for a node the diff kept, plus up to 0.35 for how much of its head (callee and first arguments,
   name and signature) survived.
4. **Same shape** — spans of its type, scored by shared tokens, neighbours still beside it, and nearness.
   `fn(foo, bar, baz)` → `fn(foo, bar, baz2)`: a new id, 7 of 8 tokens and both neighbours, so it re-places on its own.
5. **The typed strategy** — a re-scorer of same-shape candidates (*Second slice*, above); the editor doesn't give it
   signals yet.

*A policy* turns the best score into what happens: at or above `autoAt` (with no close second) it re-places on its own;
at or above `askAt` it's *uncertain*, shown with confirm and re-place; below, *orphaned*, kept with its last file and
line. Every resolution records its strategy and score; a corpus of edit cases scores pipelines and policies against
each other. Observed annotations use 1–2 only. An authored annotation found by 2–4 is rewritten by its owner (each
person writes only their own files), so the next read finds it by 1; others' resolve on read without being rewritten.
Baselines come from git's objects only, so this works for committed code.

**Storage:** `.silo/<collection>/<user>/<file>.jsonl`, one sorted line per annotation, `merge=union`, folded on read by
id, the last update winning, tombstones (a dismissal, so a merge can't bring it back) folded the same way; a collection
may partition further (evidence by environment).

**Who does what:** silo (lib `util/silo`) has the line types, the fold, strategies 1, 2 and 4, the policy and the
resolver, all pure. The editor's BABLR worker has spans with shapes and neighbours, references for ranges, and strategy
3, reached through two batched commands typed in `@brianjenkins94/editor-api/annotations`:
`editor.annotations.refer(text, file, ranges)` and `editor.annotations.resolve(text, file, refs, { observed })`. A text
BABLR can't parse answers `unparsable`, never a lost annotation: what's placed stays put until it parses, and the file
is flagged in Problems. Core reads baselines from git; notes (extensions/notes) and evidence are its users. A note whose
code moved to another file follows once that file is saved (a tombstone in the old file's notes); a move that arrives
committed (pulled) isn't a changed file, so that note is asked about.

**One worker, one store of parses.** One BABLR worker answers every request: notes, the hover, the hints, live values,
every annotation's resolution and, at a preview run's end, every version of every file it ran. Its time is parsing
(about 217 ms a KB in the browser; message passing and IndexedDB don't show), so the worker keeps each text's parse —
each code node's type, range, id and token text, and the comments' ranges (workers/bablr-parses.ts) — by
`PARSE_VERSION/blob` in IndexedDB's `bablr` › `parses`, gzipped, the newest 4,000, 64 held in memory, and every request
starts from it (`bablr.parse`, `spans`, `refer`, `resolve`, the cosmetic verdict and edit groups). A parse kept is read
back in about a millisecond against seconds parsed; a first parse is as slow as it was. Not committed (derivable, ~9×
its source) and not in the workspace's zen-fs (its one shared buffer holds the source). Requests go one at a time
(workbench/bablr.ts) and callers ask one file at a time, so a pool of workers would change nothing until they ask for
several at once; one is held for a general, hardware-sized pool in lib (the user, 2026-11-27), as BABLR allocates hard
and a page's workers live in its renderer.

**Notes** show beside their code in the Margin, not as comment threads to open: something to go and open is too easy to
ignore (the user, 2026-11-06, of panels). Add Note is in the palette and the editor's menu, on the code selected or the
cursor's line, and in the lightbulb on a selection. What else happens to one is on the lightbulb of its line too:
dismiss it, or, lost, put it back where the cursor is. One whose code changed, or perhaps moved, asks *Still about
this?* with *Keep here*. Agents add them with `notes_add`, and `decisions_for` returns a file's notes.

## Live values

What one run did, beside the code: for each line, the values it computed, a column per time it ran — the right-hand
side of Bret Victor's *Inventing on Principle* binary search. You read the code on the left and see, line by line, what
it was in this run: `mid = 2 | 4 | 3`, `value = 'c' | 'e' | 'd'`, `return 3`. It's the Margin (extensions/margin), the
file's runtime column.

- **Its values come from a debug session.** The debug worker records each statement's values as it runs them (tsval's
  `trace`, beside `observe`), and the debugger's adapter passes them on as the run contract's custom events (`values`,
  `ended`, `ask`), so any debugger can feed it. This is what a run showed, in memory; runs are kept as traces (*Runs
  kept, as balls*), evidence summed apart.
- **Bounded**, because a session can run forever: a value as the debugger's Variables view shows it, a loop's first
  50 turns, 2000 values a call and 200 calls, the rest counted and said ("… 20 more values not kept"; `LiveRecord`,
  packages/editor-api/src/values.ts).
- **A preview's page can't stop**, so a breakpoint in its code is a recorded stop: what's in scope each time its line
  runs, shown the same way (RUNNING.md, *Apps: recorded stops, not live ones*).
- **One way to run.** What a program reads from outside is mocked in the Margin, not given by a second way to run it:
  every run is a debug session (RUNNING.md), and a value or `process.argv` is mocked from the lightbulb on its line by a
  rule (RUNNING.md, *Rules*). A call that stops at its line asks there (RUNNING.md, *Capability stops*).

### The right-hand side, not an overlay

Not drawn over Monaco's text but a pane beside it — literate programming, explanatory prose beside the code it
explains, and Victor's values are the same thing. Drawing over the text was tried (Code Hike in an overlay): anything
Monaco inserts into a line (inlay hints, inline suggestions, word wrap, folding) breaks the alignment there. The pane is
an overlay inside the editor, not an editor group of its own: one scroll, nothing to synchronize. Monaco is the row
sizer: a cell taller than its span gets a view zone after the span's last line for the difference, so the pane and the
code can't drift. The pane's tabs are pane views (ARCHITECTURE.md, *Extension points* 4); the Margin's content is data
that core's pane-views.ts draws. It opens once a file has something to show (values, a question, how a run ended).

- **Coverage is in the margin's gutter column.** Gutter icons cost breakpoints: VS Code won't set one on a line whose
  glyph margin holds another extension's icon (`marginFreeFromNonDebugDecorations`, which lets through only codicons
  and its own test coverage's class, a class an extension's decoration can't choose). So the margin draws it
  (extensions/margin/coverage.ts) in a column at the left end of the line-decorations lane, where VS Code's change bars
  went (`scm.diffDecorations: none`; the shell's Changes panel is the git UI), each mark as VS Code draws a change bar:
  VS Code's coverage colours are tints for a whole line-number cell, too faint for a 3px bar. How the last run ended
  short is in that column too: ✕ where it crashed (tsval's `throwSite`: by the time an uncaught error reaches the host
  its frames have unwound), ■ where a stopped session was paused.
- **Everything a run put on a line follows its code through cosmetic changes** and through edits elsewhere: each item
  carries its node's range in the text that ran, anchored once to BABLR's span and drawn where that span is found now.
  **A statement with a body is anchored by its head** — an `if`'s condition, a loop's header, a function's name —
  because a body's span changes with any token in it (a semicolon dropped inside orphans the whole `if`; the
  condition's survives). Half-typed text that doesn't parse follows the lines around the edit instead, until it parses.
- **At a stop, its values are VS Code's own inline values too** (ARCHITECTURE.md, *Extension points* 6), so they'd show
  with no pane beside the editor (a desktop build). A value can be set at a stop from its row, as a literal, never run.

### Live runs

Victor's immediate connection: the file runs again and the margin shows what it did, without Run. It rests on every run
being a debug run (RUNNING.md) and on tsval being fast enough: a small file's run, session and worker included, takes
170–330 ms from the workbench (`extensions/tsval/live-run.ts`).

- **When.** On a save (the last of a burst of saves, 250 ms apart; not again if that text started a run in the last
  second), and every `run.liveRuns.interval` (5 seconds by default, 0 for saves only) while the file in front of you,
  edited, differs from what its last run ran; the interval runs the text as it is, saved or not. An edit stops the one
  going, and so does starting a run of yours of that file; none starts while one of yours is going. A save reformats
  first when the workspace fixes on save (ESLint's), so a spec finds rows by what they say, not their line.
- **Quiet.** A tsval debug session with no debug toolbar or Debug Console, not in the running list, stopping at nothing
  (breakpoints are yours to hit with F5). A rule still applies. What it prints goes nowhere: what it did is the Margin.
- **What it does to the world: nothing it wasn't allowed.** Nobody is watching (a rule's `trigger is edit`), so it asks
  nothing: a rule's given result first; a read the policy allows made for real; else what the call returned when it
  last ran for real, if recorded (`.silo/local/recorded.json`; its line says *replayed*); else **skipped**. A write to a
  workspace file goes into the run's own layer, which it can read back and which is gone when it ends, so a program that
  writes then reads still goes the way it would. A call it didn't make has *Pin…* and *Rule…* on its line, always shown:
  a value a past run saw there, or any rule, either for runs after an edit alone (`extensions/margin/pin.ts`). A run you
  start isn't under them, so it can still stop and ask.
- **How long.** It ends at its first idle (a server waiting for requests opens no preview), at a budget of steps, or
  after 3 seconds of waiting on what's pending, since a promise nothing settles would otherwise hold it. Only a finished
  run replaces what the margin shows: one stopped by an edit, or of text that doesn't parse yet, tells nothing.

To VS Code a live run is a session like any other, which costs twice. F5 only starts a run while nothing's debugging, so
pressed just after a save it would do nothing: while only live runs are going F5 is bound to start one anyway
(`run.liveGoing`, tsval's manifest). And the Debug Console opens on a page's first session, which a live run would use
up: the first of yours is told to open it. A spec that counts runs or reads what they said seeds `run.liveRuns` off,
since a save starts one of its own.

Not yet: running again each test and program whose trace holds code the save changed (what a save reaches), and a
line's *replayed* or *skipped* kept across a reload with its buttons (a run restored from `.silo/local/traces/` shows
the value and not *Pin…* or *Rule…* until the next one).

### Runs kept, as balls

Jack Rusher's *Stop Writing Dead Programs* (Strange Loop 2022). Each run of the file is kept, the last eight, with its
values and how it ended: the record of what things were in that run. At the Margin's top, a ball for each, the latest
held, the colour how it ended (ran, crashed, stopped short). A finished run rolls its ball down the gutter column through
the lines it went, in the order it went (at most 400 steps), then the ball settles. Picking an older ball shows its
values again, where its code can still be found, and rolls its ball.

A run going for more than a second has its ball out beside the line it's on, following it batch by batch, and settling
where it ended rather than rolling from the top. A run holds the debug worker while it goes, so the values are told
from its trace every quarter second, not only by a timer; and each batch says where the run is even when its values
there weren't kept (`LiveBatch.now`), so the ball follows it past the bounds.

**Kept across reloads, deduped** (lib util/silo/traces; extensions/margin/runs.ts). A finished run is kept as a trace
(its values, calls, how it ended, what it read, the text it ran) in `.silo/local/traces/<file>.jsonl`, and identified by
its code: the BABLR span ids of the top-level declarations it executed, each value by the span around it. A reformat, a
comment or an edit to a function the run never called leaves it the same run (*3 runs alike*); an edit inside anything
it executed makes another. **Never in git**: a value can hold anything a run read, so traces stay on the machine; what
runs observed is shared as evidence, summed (*The model*), and a run's envelope in `.silo/runs/` (no values).

Not yet: a picked run's own coverage (the gutter shows the latest's).

### Projections: cards

A program shown as something other than its text, and later edited that way: macOS Automator's column of action cards,
each with its options and results, typed values flowing between them, Step and Run, a log with each action's duration.
Most of it is here for other reasons: a function's statements with durable identities (the cards), a call's arguments
(a card's options), the types a run observes (what flows between cards), the Margin's live values (results), the tsval
debugger (Step and Run, and back), recording a call's result at its seam (Record), runs and profiles on spans (the log),
rules (a card's settings).

The model: **the text is the truth, cards a view of it** (reading first; writing back after). **Interlocking**: a card
shows what it takes and gives, and one dropped in is offered only where its input is satisfied; statement order stays
the control flow. **One editor for options**, drawn from schemas as rules' are. **No black boxes**: a library card is a
function in the same material. **Not only games**: the event sheet is this loop with a game palette; a script, a
server's routes, an app's state are other palettes. A projection is a tab in the pane's strip beside *Margin*, not a
third column, since the code and the pane are already a line-for-line grid. The pane draws groups as cards
(components/monaco-vscode-api/pane.ts); the Margin gives none since the reduction.
