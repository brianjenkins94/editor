# CLAUDE.md

## Styling

All styling goes through `packages/theme` (its README is the vocabulary, and the why after it). ESLint enforces it, and its
messages name what to use instead.

- **Components:** Web Awesome's, imported from `theme/components/<name>` (the allowed set is that folder;
  [Web Awesome's docs](https://webawesome.com/docs/components/) describe each), and the theme's own composed ones
  (`@brianjenkins94/app-window`), which publish as packages from `components/<name>` (the README's *Published components*). Never `@awesome.me/webawesome` directly, and never a native element Web Awesome has a
  complement for.
- **Layout and type:** Web Awesome's utility classes (`wa-stack`, `wa-cluster`, `wa-gap-*`, `wa-heading-*`, …). Class
  names are a closed set.
- **Values:** `--wa-*` tokens, never literal colors, sizes or radii; in VS Code's document and the shell `theme/vscode`
  maps them onto `--vscode-*`.
- **Anything else** is a surface's styles: Stitches, in `packages/theme/src/styles/<surface>.ts`, imported from
  `theme/styles/<surface>`. Nothing outside the theme calls Stitches (`theme/stitches` is the theme's own) or has a
  stylesheet. It's budgeted: `packages/theme/budget.json` may only go down
  (`node --test packages/theme/test/budget.mjs`). If you remove styling, lower the budget; if you must add, raise it
  there, where the diff shows it.

## Spans

Anything someone may one day need to explain is a span, from `@brianjenkins94/util/logger` through the context's
source logger (observability's `relayLoggerToHub`), so it shows in the monitor, `metrics_query` and `logs_query`
without a profiler. Not `console.*`, and not a pair of `performance.now()`s.

- **What gets one:** whatever crosses a boundary (a realm, a hub request, a filesystem layer, the network, a worker,
  IndexedDB), waits, or does work a person waits on (a load, a parse, a walk, an install, a command, a tool call).
- **The function form:** `parent.span("<feature>.<operation>", attrs, async (span) => …)`, which ends itself on
  return or throw. A handle only when the end is an event somewhere else, then `using` or an `end()` on every path.
- **Parentage is passed, not found:** hand the span down (it's a logger) and open children off it; across a hub
  message, send `traceContext` and `continueSpan` on the far side.
- **The name is where it is, then one word for what it does:** the file's path from the repository's root (no
  leading `packages/`, no `src/`, no extension; `index`, `extension` or a file named after its folder drops out; `/`
  as `.`), then the word: in `packages/editor/extensions/history/ledger.ts`, `editor.extensions.history.ledger.reach`.
  ESLint holds it (`logger/span-names`, util's): `--fix` writes the place and keeps the word, so a moved file's
  names follow it. The feature a span belongs to is joined from its path at read time, through the ledger's paths.
- **Attributes** say who asked (`caller`), what (`op`, `path`) and how much (`bytes`, `count`); results go on
  `end({ … })`. No secrets, no contents.
- **Hot paths are counted, not spanned:** something done thousands of times a second (a zen-fs lookup, a provider
  `stat`) adds its count and time to the span that caused it (`end({ "stats": n, "statMs": t })`) and to a
  metrics-plane gauge. A span per call only when asked for, as `editor_trace` keeps VS Code's log.

## Features

The feature ledger (`.silo/features/`, a file a feature; packages/silo/README.md, *The feature ledger*) is what's been decided about
features, and `silo check` (CI's `silo` job, `.github/workflows/silo.yml`) holds the code to it:

- **Everything is attributed** — the rewrite's outcome is every code file owned by a feature, tests, scripts and vendored
  code included. A check covering less than that means the work isn't finished. One owner per file is where it starts,
  not a rule: how to handle sharing is reassessed from runs and traces, once silo can ingest them.
- **Replacing an approach removes the old one in the same change** — delete what only it reaches (the editor's *What …
  reaches* on its way in lists it, with its package manifests' entries) and `silo status` it removed with where it went.
- **The ledger declares the features** — an entry holds what a feature is for (`what`, `docs`), the `area` it's in, and
  what it owns (`ways`, `paths`, `tests`); `silo check` holds the area to the code its tests run. `silo check` fails on a way in no feature owns, so a new command, view, setting, tool or hub
  request goes in the `ways` of the feature it serves, in the same change.
- **An active feature has tests** — `silo check` fails on one that names none, unless its `why` says why (`no tests: …`).
- **Features are the unit of work; the rest is derived** (packages/silo/README.md, *Work*) — something to build is a
  ledger entry with status `planned` and the tests that say it's done; what's to do (planned features, failing tests,
  findings) is computed from the ledger, the runs and the checks, in the Work view and `silo check`'s line, not written
  down beside them. A planned feature whose tests are there and pass is drift until it's made active. A gap or a
  follow-up found while working is a planned feature; something set aside, a parked one; a decision only the user can
  make, a question in the `open` of the feature it's about. There's no list beside the ledger (NEXT.md went 2026-11-29).
- **An experiment starts with an entry** — `silo status "<name>" experiment "<why>" --until <date>`; it expires by
  default, and `silo check` says so.


## The queue

What was found that someone should look into (new error groups, the weekly review of agents' tool use) is queued in the
API, shown on the admin app's Queue page (packages/api/README.md, *The queue*). Asked to address the queue:
`npm run queue` in packages/api lists what's open; for each, find out what happened and do what it needs (an error
group: its occurrences and stack, `#/errors/<ref>`; the weekly review: debug-mcp's `agent_usage` and its findings), then
`npm run queue -- --close <id> --outcome "<what was done, with the commit if any>"`. It needs wrangler logged in (or a
`CLOUDFLARE_API_TOKEN`); without, the Queue page (admin.unusuallygood.dev, `#/queue`) in the user's signed-in browser
does the same. Something found that needs
deciding, not doing, goes in the `open` of the feature it's about (its file in `.silo/features/`), and the item closes
saying so.

## Agent tools

An agent's tool (`packages/editor/app/tools/<family>`, debug-mcp's) lets an agent do what a person already can in the
editor; it isn't a way in of its own. What it does has a command, view or panel first, and the tool asks the same hub
request or runs the same command. A tool only an agent could use is a gap in the editor: build its UI, then the tool.
Reading what's on screen (`editor_state`, `editor_problems`) counts, and so do tools about the agent's own connection
(`tabs_list`, `tree_state`). The tools from before this rule all have theirs since 2026-11-19.
