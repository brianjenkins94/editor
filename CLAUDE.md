# CLAUDE.md

What a repository is, and how to run it, is in its `README.md`. This file is how its author likes to work and how
they like things written, in every repository. From *The rebuild* on, it's the editor's own.

When the user corrects how something is written or how we work, the correction becomes a rule here, with its reason.
Fixing the one instance isn't enough.

## How we build

Stub first, then build what gets hit. Don't race ahead.

- **A stub is the shape and nothing else:** the signature, the types that are a contract, and a body of
  `throw new Error("Not yet implemented.");`.
- **A stub is built when something hits it:** a test or a run reaches the throw. Build that one, and only as much of
  it as the hit needs. Its neighbours stay stubs.
- **Stubs can stay:** a "Not yet implemented." nothing reaches yet is fine to leave in, however long.
- **The happy path first:** tests write valid input and check what comes back.
- **No test for completeness' sake:** a test earns its place by catching what other tests failing wouldn't already
  signal. Code that only wires tested functions together, like a command line's flags and exit code, gets an
  `untested` reason in its feature's record instead.
- **A test fails when its feature's `why` stops being true:** one that pins down a line, a branch or how the code
  happens to work breaks on a rewrite that changes nothing anyone relies on, and passes while what they rely on breaks.
  A test from before the rebuild comes back only if it meets this, rewritten as needed; fewer tests, each with a reason.
- **Don't ask about what nothing hits yet:** take the default, the spec's or the obvious one, and leave the question
  where it's tracked. A decision is due when a hit needs it.
- **A question brings its context:** what the thing is, where it sits in what a person does with the tool, and why it
  has to be decided now. A name from the code, like `Snapshot`, is explained the first time it comes up.
- **Decisions and open questions live where the project keeps them:** the spec's Open questions, or a record. Not in
  chat, where they're lost, and not here, which is only for how we work.

## Layout

`index` is the implied entrypoint. A thing starts as one file, `feature.ts`. When it outgrows that file, it becomes a
folder, and `feature.ts` moves to `feature/index.ts`, with its new pieces beside it.

Import it as `./feature`: no extension, no `/index`. That way an importer doesn't change when a file becomes a
folder. In lib, `util/esbuild/index.ts` is imported as `./util/esbuild`.

The top level stays minimal: `.github/`, `.vscode/`, `.gitignore`, `CLAUDE.md`, `eslint.config.js`, `LICENSE`,
`package.json`, `README.md`, `tsconfig.json`, plus `.backlog/` and `.silo/` where a repository has them, and
`.mcp.json` where an agent session starts an MCP server there (the editor's starts debug-mcp). Everything else goes
in a folder.

The app's entrypoint may sit at the top level, but it's better as a folder with an `index.ts`, so
`npx tsx <folder>` runs it.

## Setup

- **No build step:** `tsx` runs TypeScript directly, and `tsconfig.json` has `noEmit`.
- **ESLint is the formatter:** it fixes on save, for JS and TS only. Prettier is unwanted. Style rules are hidden in
  the editor, because saving fixes them.
- **Code is indented with tabs; JSON with 2 spaces.** The preference is tabs, but the ecosystem writes JSON with 2
  spaces (npm rewrites `package.json` that way), so JSON follows it rather than fight it.
- **The ESLint config is `eslint.config.js`:** a `.ts` config needs `jiti` installed just to load it.
- **Types are loose, with a few strict checks:** `strict` is off, but `strictBindCallApply`, `strictFunctionTypes`,
  `noImplicitReturns`, `noImplicitOverride` and `noPropertyAccessFromIndexSignature` are on. The last is the
  compiler's half of brackets meaning "may be absent".
- **Dependencies float, and no lockfile is committed:** `latest`, or `*` for a peer; util comes from its Pages
  tarball. Every install takes the newest release that's been out for a week: `silo install` applies that cooldown
  itself, so there's no `preinstall` hook. New versions bring security fixes, and taking them as they come beats a
  task to update everything someday. Node is 24 or newer, as an ES module (`"type": "module"`).
- **Where `silo install` can't run yet, npm takes the cooldown:**
  `npm install --before="$(date -u -d '7 days ago' +%Y-%m-%dT%H:%M:%SZ)"`. npm skips install scripts it hasn't been
  allowed to run, and that's fine until something needs one.
- **npm installs locally, pnpm only in CI:** lib's setup action makes the checkout a pnpm workspace for the run, and
  pnpm refuses things npm lets by. A `package.json` change that npm installs can still fail CI, so it gets pnpm's
  resolve before it's pushed: in a clone with that action's `pnpm-workspace.yaml`, `npx pnpm install --lockfile-only`.
- **A package others reach by `file:` takes our tarballs as dev dependencies:** pnpm refuses a URL dependency under
  a `file:` one. Its code still finds them: npm and pnpm both install a linked package's dev dependencies in its own
  folder, and a consumer of its tarball brings its own. No `*` peer for them either: it only declares a need every
  consumer already meets. A package from the same repository is the exception, taken from its folder
  (`"@brianjenkins94/hub": "file:../hub"`): from Pages, the linked package installs a second copy beside the
  consumer's, and TypeScript sees two `Hub` classes. Lint failed CI that way at `a214439`.
- **`.gitignore` is lib's, copied whole:** GitHub's macOS, Node and Visual Studio templates, then an Addenda that
  ignores every lockfile.
- **Config files hold only this project's settings:** one copied from another project loses that project's ignores,
  rules and excludes.
- **A package has a `tsconfig.json` only to override the root's:** the root's is every package's, and `tsc` and
  typescript-eslint find it from any folder. A package's extends it and holds only the values its code needs changed,
  each because of where that code runs: api's Workers types, monaco-vscode-api's `experimentalDecorators`. One that
  restates the root's drifts from it: api's, debug-mcp's, hub's and observability's had their own strictness, and hid
  errors the root's checks catch.

## Code

lib's `util/eslint.ts` (`@brianjenkins94/util/eslint`) is the style: what it can check, it checks, and its comments
say why. This section holds only what a linter can't check.

The evidence is lib at 629bb38 (2025-07-23), its last commit before AI wrote in it. Code marked `FROM:` or `SOURCE:`
there is borrowed and keeps its own style, so it says nothing about this one. What Claude wrote isn't evidence:
lib's commits from 2026 on, and the files lib's `VIBES.md` lists. Where it differs from 2025, ask.

- **Callbacks are `function` expressions:** `.map(function(line) { … })`. An arrow is for a callback that is one
  expression: `.filter((path) => path !== "")`. Lint allows both, so this is the writer's call (2025: 167 to 65).
- **A callback that calls itself is named:** `new Promise(function recurse(resolve, reject) { … })`,
  `setTimeout(function poll() { … }, 500)`.
- **Brackets mean "may be absent", dots mean "is there":** `options["timeout"]`, `result.errors`. A linter can't read
  that intent, which is why `dot-notation` is off.
- **Compare explicitly:** `!== undefined`, `=== null`, `.length > 0`, not truthiness.
- **Error messages are sentences:** `throw new Error("Unable to find table.")`.
- **Types are inferred unless they're a contract:** write code the compiler can trivially infer, and leave a
  parameter untyped where its use makes the type obvious. Be explicit where a type is a contract (what another
  package calls, a file's format) or is shared across files.
- **No doc comments:** no module headers, no `/** … */`. A name says what a thing is; a decision record says why.
- **Comments are few, and a flag is tagged:** `// TODO:`, `// WARN:`, `// WORKAROUND:`, `// SOURCE: <url>`.
- **A module that can run on its own says so:** `if (isEntry(import.meta)) { … }`, and its tests go there, on
  `node:assert`'s strict mode. No test runner. Code that runs in a browser too does the same: the editor's Vite
  setup serves `util/env`'s `node:` imports and `process` from unenv (util's `polyfillNode`), so it loads there.
- **An inline test awaits at the top of its block:** no async wrapper. `assert` is typed,
  `const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;`, or TypeScript refuses
  the assertions. It's imported there, not at the top, as is anything else only the test uses, so the module carries
  no test code when imported. A bundle carries none either: a bundle is never the entry, so its build turns
  `isEntry(import.meta)` into `false` and the block drops out, top-level `await` and all (an extension's CommonJS
  bundle can't hold one).
- **An inline test doesn't import a module that imports its own:** the module is still running its top-level `await`
  as the entry, so the import waits on it forever, and Node exits with 13. Test the function itself, not its caller.
- **A test that needs files writes them:** into a folder from `fs.mkdtemp`, removed in a `finally`. No fixtures held
  in memory and handed in.
- **Two copies make a helper:** code written a second time, tests included, moves into one function, so a change to
  it is made once. Within a package, that is. A small helper copied across packages can stay copied: moving it to lib
  costs more than keeping two copies in step.
- **Code reads the disk itself, through `@brianjenkins94/util/fs`:** the editor backs `node:fs` with ZenFS, so the
  same code runs in the browser. No snapshot of inputs handed in, and no adapters. Nothing can be spawned there
  (`ENOSYS`), so code that spawns needs a way without, as silo's `git.ts` falls back to isomorphic-git. almostnode is
  the exception: it's a program's own `fs`, so it takes `node:fs` whole, with all of Node's API and a file's raw bytes,
  which util/fs leaves out (its import says so, past `ts/no-restricted-imports`).
- **A command line is `@brianjenkins94/util/juvy/cli`:** `subcommands`, a `command` each with a `juvy` config, and
  `run(app)` under `isEntry`, as backlog's `packages/backlog/cli/index.ts` does.
- **Work runs in a span from `@brianjenkins94/util/logger`, so a trace shows which code ran, inside what, and for how
  long.** Lint's `logger/span-names` fixes a span's name: where it is, then one word for what it does.
- **Spans nest by hand:** the logger keeps no ambient context, so a span's parent is the handle it was opened from,
  and `log.span(…)` starts a new trace. A function that does work takes its caller's span last, as
  `parent: Logger = log`. It opens its own with `using span = parent.span("backlog.check.check");` and passes `span`
  to what it calls. Only an entrypoint, like a command's handler, opens from `log`. `using` ends the span when the
  function returns or throws. `parent.span(name, attrs, function(span) { … })` lasts as long as its function instead,
  and is also the active span in a runtime's tracer (`setTracer`, for Workers or OpenTelemetry).
- **What only CI does sits behind `isCI`** from `@brianjenkins94/util/env`: releasing, minifying, a repository
  checking itself. Not what's run while developing, though, where it would mean typing `CI=true` before every run.
- **Few dependencies:** an optional one is imported where it's used, in a `try`, so the rest works without it.

## Common code

Whatever more than one repository needs goes to lib, as part of `@brianjenkins94/util` (`lib/util/<name>`), in the
commit that first needs it. A repository keeps only its own command line and its records.

A tool's code lives with the tool, not in lib, unless more than one consumer uses it. lib keeps what lib itself runs
(its setup action, its install hooks and its own tools) and what two or more consumers import, with what those import.
A module with one consumer lives in that consumer, where a change to it can't break another. So silo's install,
layout, evidence, paths, runs, select, policy, annotations and `enforce/` decide and broker stay in lib, and its
single-consumer modules are in the editor's `packages/silo`. Move code out of lib in two steps: the consumer switches to its own copy first, then lib
drops the module, because nothing pins util's version.

lib's main is the release. A push that passes lib's `ci` is published by `cd` to Pages, and consumers install
`util@latest.tgz` with no lockfile, so it reaches them on their next install. A change to util must not break a
consumer, because nothing pins the version before it.

## Commits

One line, no body. Say what changed, in a few words: "Use pnpm", "Fail on failure", "`mapAsync` filters now",
"Don't exit early from the shell script". The reasoning goes in a decision record, and the diff speaks for itself.

Commits go on `main`, not a branch, unless a branch is asked for. Every repository's history is commits on `main`.

## Prose

From backlog's spec (its 91 revisions were edited with the user) and the editor's sections below:

- **The rule first, then why, then what follows from it.** "If evidence could fully decide a field, don't store it…
  This is why there is no `planned` status."
- **Name what enforces a claim:** a rule's key, a test, a file.
- **Say what's true now and why, not how it got there.** History lives in git.
- **Plain words and short sentences.** A number beats an adjective: "780 KB over 640 runs".
- **Examples are real:** `F-12`, `src/editor/find/`, never `foo`.
- **Say whether a thing is stored or derived.** Store what a person decided; derive the rest.

## The rebuild

`packages/` holds backlog and silo, and the rest of the editor comes back one feature at a time, in the order
[PLAN.md](PLAN.md) gives. Each step writes
its backlog record first, then brings its files over whole from the old tree: the `pre-cut` tag, checked out beside
this one as `../editor-reference`.

tsval is an exception: it's rebuilt stub first, not brought over. The old one was built whole in a day from a brief,
against test262 before anything ran a real program in it, and before lint, so it came in full of warnings. Its
`src/` and the brief (`git show e037ff52:ASSIGNMENT.md`) are a reference for what each kind of syntax must do.

The debugger is rebuilt stub first too (D-5), in Run File's worker: the old one drove old tsval's VM, which the stack
machine doesn't have. `pre-cut`'s `packages/editor/extensions/tsval/` and editor-api's `runtime.ts` are a reference for
what each request of the debug protocol must do.

almostnode is the third exception: it's upstream's code, forked at 6ab61f3 (`.backlog/features/F-41 - almostnode.json`), not
`pre-cut`'s copy. It keeps only what the editor uses: the runtime, the virtual filesystem, the server bridge, the Vite
dev server and the instrumenter. Past that it's changed only where the editor needs it. `pre-cut`'s README is a
reference for what that was: unenv's built-ins, TypeScript's CommonJS emit, and the hook that hands a program's own
files to tsval.

Both are ours now, so both are linted as the rest of the editor is, with nothing ignored. What almostnode kept of
upstream takes this code's style, not upstream's: an ignore is how the old tsval came in full of warnings.

Until a package is back, a section here that names it describes the editor at `pre-cut`: *Styling*
(`packages/theme`), *The queue* (`packages/api`) and *Agent tools* (`packages/editor`, debug-mcp). Each holds again
from the step that brings its package back.

## In the editor

Everything is meant to run in the editor: it's the author's development environment. A test, a script, the editor in
use: each runs there, and each run is kept (`.silo/runs/`) with what of the code it ran. That's how a feature's code is
found: from what ran, not only from tests. A way of running code the editor doesn't have yet is a gap in the editor, so
the terminal is a stopgap until the editor closes it, not where the work belongs.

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
