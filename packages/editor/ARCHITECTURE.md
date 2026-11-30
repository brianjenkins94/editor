# editor — architecture & "where does this code go?"

The editor's core spans five runtime **realms** (separate JS execution contexts). Most "where should this live?"
confusion is really "which realm does it need to run in?" — so this doc is the realm map plus a placement procedure.
What an extension may plug into is *Extension points*, below; how a run's real effects are decided is *Capabilities*.

Every code file is a feature's: the ledger (`.silo/features/`, a file a feature) says what each is for, what it owns
and which doc explains it, and `silo check` holds the code to it. A removed feature's entry says what it was and the
commit that removed it; what the editor was before its reduction is the `full-editor` tag (*The rewrite, in place*).

## The two axes behind every placement decision

1. **Which realm?** — decided by *what the code needs to touch* (DOM? the vscode API? the workspace filesystem?
   tsserver's Program? heavy CPU?). Placement follows the CAPABILITY the code needs, not the feature it belongs to.
2. **Engine or binding?** — a pure, reusable **engine** (fewest host deps, node-testable) kept separate from a thin
   **binding** that maps it into one realm. This axis cuts across every realm.

**Portability caveat — the tie-breaker on Axis 1.** The **workbench iframe** realm is *our* custom
monaco-vscode-api boot; it does **not** exist in desktop VS Code, and neither do the browser shims that recreate
what desktop ships built-in. Split product functionality by one question: **does desktop VS Code already provide
this?**

- **Browser-parity shim** — desktop gives it to you out of the box; we only rebuilt it because the browser lacks the
  underpinning (e.g. **git**: desktop's bundled git extension provides it, but that shells out to a `git` binary the
  browser has none of). This is a **browser-host concern**, not meant to port: keep it browser-side (the workbench
  realm, or a browser-only extension like source-control) and don't dress it up as a portable product extension.
- **Novel functionality** — desktop does *not* provide it (the feature ledger's drift in Problems, the stepping
  debugger). *This* should be **portable**: a self-contained **extension** (ext host, `vscode.workspace.fs`, spawning
  its own workers) that runs on both our browser host and desktop VS Code.

Reserve `workbench-entry` (the workbench realm) for host-**boot glue** proper (the monaco `boot()` call, mounting
zen-fs, the terminal process factory, registering extensions) — and for browser-parity shims that have nowhere more
natural to sit.

## The realms

| Realm | Entry / key files | Can access | What lives here |
|---|---|---|---|
| **Shell** (top window) | `shell/`: `main.tsx`'s `renderShell()` branch → `shell/shell.tsx`, its features (`shell/feature.ts`'s list) | DOM, the shell hub; the sign-in (`shell/session.ts`: a DPoP key and the API's tokens — GitHub's token stays in packages/api) | The page around the editor: the top bar (sign-in, the GitHub popover, Commit, Reset), loading a repository from GitHub, a push's HTTP, and the RHS **review panel** (`shell/git-panel.tsx`: GitHub-Desktop-style changes, diff and commit, a pure hub consumer of `git.*`). shell.tsx is its core (the page, the hub, the theme, the panel's place); each other part is a feature module it starts and places. Loads the app in an iframe pointing back at the same page. |
| **App iframe** (`/`) | `app/`: `main.tsx`'s app branch, `app/coi.ts`, `app/vscode.tsx`, `app/tools/` (the tab's MCP tools) | DOM, `rootHub`, COI bootstrap | Boots the workbench iframe and links it into `rootHub` over the retargeting pane-link transport; serves `workbench.init`, writes a loaded repository's files (`project.openFiles`) into the workspace, and serves the tab's agent tools to debug-mcp. Owns the top of the hub tree. |
| **Workbench iframe** (`/__vscode__/host.html`) | `workbench/`: `workbench-entry.tsx`, `workspace-fs.ts`, `git-engine.ts`, `git-service.ts`, `git-review.ts`, `git-push.ts`, `git-history.ts`, `terminal/`, `node-runner.ts`, `runs.ts`, `test-runs.ts`, `ata.ts`, `tarballs.ts` | **the vscode API *and* zen-fs** (both live here), DOM — but it is OUR boot, so nothing here ports to desktop VS Code | Host-boot glue: the monaco `boot()` (VS Code's full workbench lays itself out, minus the menu bar and title bar, which the shell's chrome replaces), mounting zen-fs, capturing the vscode API, the terminal process factory, registering extensions. And core's services, on the hub: git (the engine and service: browser parity for desktop's built-in git), the review's hunks, the run registry and runner, the tests for agents, packages and types from the CDN, the agents' workspace tools, the editor's state, the architecture store. |
| **Extension hosts** (`LocalProcess`, sharing the workbench's realm; `LocalWebWorker`, a worker) | `extensions/<name>/extension.ts`, `extensions/history/ts-plugin.js` | the vscode API (files through `vscode.workspace.fs`) — **no DOM, no zen-fs**; the hub only in `bridge` | One extension per feature (*Extensions: which one, which host*, below). `LocalProcess`: `bridge` (core's crossing into VS Code, and the only extension on the hub: the uplink, the workspace runtime and its files, every debugger's run-contract events, capability decisions and stops, the terminal's auto-attach — another's records reach it, for observability alone, through `observeExtension` as `ext:<name>`) and `tsval` (the stepping debugger), which needs what only that host has. `LocalWebWorker`: `eslint` and `cspell` (each the real program under almostnode in a worker of its own, from a toolchain the build traces and packs; eslint is the web implementation of `dbaeumer.vscode-eslint`, its records on the hub through `observeExtension`), `change-problems` (a tsserver plugin of its own: TypeScript's side of a change's problems against HEAD, which core's code-problems.ts asks and the review panel shows on each changed file's row), `history` (reads the program and holds the ledger to it: drift in Problems, `history.decisions`; its plugin runs *inside tsserver*, reusing its `ts` and its Program), `capabilities` (what code can reach, from its own tsserver plugin, shown and decided on the code: *Capabilities*), `margin` and `notes` (views in the pane beside the editor: *Extension points* 4), `insights` (what runs did, on the code; the status bar's monitor), `cosmetic` (formatting-only changes marked), `type-queries` (`// ^?`), `source-control` (VS Code's Source Control view on core's git), and VS Code's own TypeScript extension. |
| **Workers** (`dist/lsp/*`) | an extension's own sit in its folder (`extensions/tsval/debug-worker.ts`, its modules in `worker/`, one feature's each) — only what is messaged in | nothing host-y | Heavy/blocking compute, off the UI thread: `debug-worker` (tsval stepping a program, almostnode for its packages; top-level, from the `LocalProcess` host), and — nested in the `LocalWebWorker` host — eslint's and cspell's, and VS Code's two tsservers, history's and capabilities' plugins among them. |
| **Packages** (`packages/*`, plain node) | nothing host-y — pure | — | Engines: `tsval` (the interpreter, and its `observe` hook), `almostnode` (the node runtime a debug run's packages load in), `util/silo` (the ledger, the shared policy model: pure models and layouts), `editor-api` (what an extension imports of core's), `hub` and `observability`. Built/aliased into the realms above. |

There is also a **service worker** (`coi-serviceworker.js`, registered by `app/coi.ts`): one per origin, it stamps the
COOP/COEP headers that make every realm cross-origin-isolated (SharedArrayBuffer) on a static host, and resolves the
CDN `node_modules` overlay. Not a place you put feature code. It sits at the package root beside `index.html` and
`main.tsx`, because a service worker's URL is its scope.

**The folders are the realms.** A file's folder says which realm runs it: `shell/`, `app/`, `workbench/`, `workers/`,
and `extensions/<name>/` (that extension's host, and the workers it spawns). What more than one realm runs is in
`shared/` (`workspace-changes`, `theme`, the architecture reports, almostnode on the workspace as every worker that
runs a program has it: `zenfs-vfs`, `workspace-runtime`), and the shapes one realm serves and another reads (`runs`,
`git-hunks`, `git-remote`); build-time Vite plugins are in `build/`. What an *extension* imports of core's is
editor-api's, not `shared/`'s — the `.silo/` stores (`./policy`, `./effects`), worker failures (`./failures`), the
network probes (`./probes`), almostnode over the runtime's files (`./runtime-vfs`) — so an extension passes the test in
*Extensions: which one, which host*. One exception, decided: tsval, the editor's own debugger, mounts the workspace's buffer as
core does (`zenfs-vfs`, `workspace-runtime`; *Extension points* 2). Lint holds the line (`no-restricted-imports`, the
root `eslint.config.js`): a relative import that climbs into another realm's folder — or, from an extension, another
extension's — is an error. Only `workbench-entry` reaches into `extensions/`, to register them; `main.tsx`, `build.ts`,
`dev.ts` and the tests may reach anywhere.

## Extensions: which one, which host

Two separate questions, and the second is mechanics, not features.

**Is it its own extension?** Yes — one per feature, using the public vscode API only, so it could ship to desktop VS
Code. A feature split across two extensions is a smell; two features in one extension is one too.

**The test.** A feature passes when it could ship in editor-contrib's place: its imports are `vscode`, editor-api and
util; the commands it runs are VS Code's or *Extension points* 3's; its files load as a contributed extension's do. The
shell's chrome and the workbench's boot aren't VS Code augmentations and aren't held to it. A feature's code that sits
in `workbench/` or the bridge is usually there because something it needs has no public way in: the fix is the missing
seam (an editor-api export, a listed command), not a move. A feature that moves takes its tests, and core keeps no
fallback for the old way.

Where one extension holds several features, the code still gives a reason:
- **tsval's are one debugger's**: stepping, test runs, terminal runs, stops, the gate, a run's packages and the rest are
  what its worker does to a running program, which nothing outside a worker can. They're apart by file (`worker/*.ts`),
  each file one feature's.
- **The bridge's each answer a worker or a session over the hub**, and it's the one extension on the hub.
- **A feature across realm folders is its realms, not a tangle.** A change's problems: its row in the shell, its request
  in the workbench, its plugin in an extension, its tool in the app, each where only it can run.

**Which host?** `LocalWebWorker`, unless it needs something only the `LocalProcess` host has:

| needs | why only `LocalProcess` | who |
|---|---|---|
| the hub | the hub is core's, and one extension is the way across (`bridge`); feature extensions get no hub, so subscribers don't spread to wherever is convenient | `bridge` |
| the workspace runtime — the workspace's `SharedArrayBuffer` and a runtime link per worker | `bridge` provides it (`workspaceRuntime()`, editor-api) in its own host; an extension's `exports` don't cross hosts | `tsval` |
| top-level workers | that host shares the workbench's thread, so a worker it starts isn't nested in an extension-host worker | `tsval`'s debug workers |

And one rule pulls the other way: **a TypeScript Program means a tsserver plugin, and a plugin means `LocalWebWorker`.**
VS Code's TypeScript extension finds plugins through `vscode.extensions.all`, which only sees its own host, and that host
is `LocalWebWorker`. A plugin runs inside tsserver with tsserver's own `ts` and its Program — every source file, parsed
and checked, unsaved edits included — reached from its extension by `typescript.tsserverRequest` (`_`-prefixed
commands). That's how `history` is built.

### Two libraries that aren't places

- **almostnode** is Node, emulated — a library each worker that runs Node code creates its own instance of: the
  `debug-worker`, for a program's packages; the dev-server worker; eslint's and cspell's. Nothing shares an instance.
- **TypeScript** comes as two copies. VS Code's is inside its tsservers, and the plugins borrow it. Ours is the
  `lsp/typescript-*.js` chunk the `debug-worker` imports: one file to download, but each worker that imports it holds
  its own instance.

## Cross-realm communication

- **hub** (`@brianjenkins94/hub`) — the composed message tree for *everything*, including the workbench boot
  handshake: pub/sub + RPC (`createRpcClient` / `serve`). Shape today: shell ↔ app over `windowTransport`; app
  `rootHub` ↔ workbench hub over the **pane-link** transport (`pane-link.ts`) — a `windowTransport` variant that
  *retargets* to the pane's live window so it survives a pop-out; workbench ↔ extension bridge over the bridge's exported
  event/function bridge; bridge ↔ its workers over `portTransport`. A message only crosses a link if the far side
  subscribed, so each realm runs standalone. The app↔workbench boot handshake is just hub messages on that link:
  the pane requests `workbench.init` (RPC, retried until interest settles), then publishes `workbench.online` /
  `workbench.save`, and the host publishes `workbench.openProject`.
- **plain postMessage** — only where the hub can't or mustn't go: a protocol dictated by someone else (the debug
  protocol, tsval's own), or a realm that must stay bare. A worker that runs a program joins the tree through the
  workspace runtime's link (editor-api's `connectRuntime`): its log, spans and servers are the editor's, its calls get
  timeouts and worker-failure handling from the hub, and it shows up by name in the architecture reports.
- **shared memory** — the workspace filesystem (below), and a debug worker's mailbox for the runtime's files
  (*Extension points* 2). No messages at all, so the architecture reports observe the workspace by wrapping each realm's
  `/workspace` mount (`architecture-zenfs.ts`).

### Instances

`?instance=<name>` runs an editor apart from any other on the origin (shared/instance.ts): its own workspace, VS Code state
and settings. Same origin means the same IndexedDB and localStorage, and VS Code names its own databases, so it works
underneath everything: imported first in each realm on the page's thread, it wraps IndexedDB's and Storage's methods to add
the name. A frame with the name in its own address is that instance's top, with its own shell; the frames under it find the
name by looking up. An instance's reset takes only its own and leaves the one service worker, which serves them all, each by
its tab; resetting the real editor takes its instances with it. Workers aren't covered: the only database one opens is
BABLR's parses, kept by the text's hash, safe to share.

A TypeScript Playground link opens in an instance of its own (shell/playground.tsx): swap the link's host for the editor's,
and the shell moves to `?instance=playground-<its hash>`, where the link's files (shared/playground-link.ts: v2, classic
with its compiler options, or `#src=`) become that workspace once the app listens, and the hash leaves the address, so a
reload keeps what's changed since. Following a link never replaces the workspace you're in; the same link opens the same
instance. The top bar's Share goes the other way: the workspace's files (`workbench.files`, the editor's scaffolding left
out) and the editor in front, as a Playground v2 link on the site's root, copied as it opens.

A workspace holds one repository at a time, and loading another doesn't lose what of the first isn't pushed
(workbench/unpushed-work.ts): before the load clears it, every file that differs from what was last pushed (the
`origin` branch's commit, so a commit not pushed counts; an unsaved editor's text over its file) is kept with its
Automerge edit history in `.silo/local/unpushed/<owner>/<repo>.json`, which the load leaves. Loading that repository again
puts each back over the fresh clone: as it was where GitHub's copy is still what it was pushed from, merged line by line
(diff3) where GitHub changed it since, conflicts marked as a pull marks them. Commits not pushed come back as changes.
The load clears `.silo/` but for `local/`, so one repository's records (its runs, its evidence) don't reach the next.

A link to a file, its lines or characters is the address's hash, with a leading slash (shared/file-link.ts):
`env/<owner>/<repo>#/src/page.ts`, `:12`, `:12-20` or `:12:5-14:2`, so it never reaches a server and is never a Playground
link's (`#code/`, `#src=`). The workbench reads its shell's address (its host's parent, not `window.top`, which is another
page's when the editor is embedded) and opens the file with the range selected once that repository is the workspace's: at
once if it is, after the load if the address is loading it (workbench/file-links.ts), and again when the hash changes.
Files: Copy Link to Selection, also on the editor's right-click menu, makes one; the hash stays in the address.

### The dev server

`vite` in the terminal (or a project's `"dev": "vite"`) starts almostnode's in-browser Vite dev server in the dev-server
worker (workers/node-worker.ts), on the shared workspace filesystem, and says its address:
`<base>/__virtual__/<tab>/<port>/`. Every request to that address is answered by the **service worker**, which calls the
server over the hub: `virtual.request.<tab>` to that tab's root, which asks its worker. An absolute path a page of it uses
stays inside its server, by its referer. A change to the workspace, however it was made, reaches the worker as
`workspace.changed`, and each server under whose folder it is sends its hot update on `preview.hmr.<port>`. The worker
starts with the first server, or the first run's server to answer, and is never stopped, so stopping a run takes no
server with it. A debug run's own server is answered the same way (`virtual.debug.<port>`, editor-api's runtime link).

### Preview windows

`preview.ready` opens a movable window in the shell (shell/preview-windows.tsx), the top frame, so it can go anywhere over the
editor: an iframe on the server's address, as many per server as you open. Each server's hot updates are posted into every
window of it and every frame its app nests, where the dev server's client in the page applies them. Closing a server's last
window stops the server; a server stopped elsewhere closes its windows.

Each window's DevTools button docks Chrome's DevTools under its page (shell/preview-devtools.ts): chii's frontend, from
jsDelivr in a sandboxed frame of an opaque origin, speaks the DevTools protocol to the shell, which answers through chobitsu,
a JavaScript implementation of it added to the page on first use (`preview.cdp`, each page's events on
`preview.cdp.event.<window>`). The page is same-origin with the shell, so it's in reach without a debugger attached; what
chobitsu can't do is pause, which is the tsval debugger's. Agents send the same protocol (`previews_cdp`).

Its Profile button samples its page for 5 seconds with the JS Self-Profiling API (shell/preview-profile.ts), which the
service worker allows by serving every preview document with `Document-Policy: js-profiling`. Each profile is published
(`preview.profiled`), and each of the app's functions' time is kept with its server's run, shown on the function's line
(RUNTIME-EVIDENCE.md, *Time*). Agents profile the same way (`previews_profile`).

The active debug session's toolbar is in the title bar of the preview window it drives too: VS Code draws its own inside
the workbench's frame, so the bridge tells the shell what the session is (`debug.state`: its type, whether it's paused,
and the port it gives as `__port`) and the shell draws continue or pause, the steps and restart in the window of that
port you used last, each sent back as the built-in command (`debug.command`, extensions/bridge/debug-toolbar.ts). A dev
server's own session has Restart there; a recorded call of its page being stepped (RUNNING.md, *Apps: recorded stops,
not live ones*) has the steps. No stop: closing the window does that.

### The service worker

**It keeps no state.** The browser stops an idle service worker and starts a fresh global on the
next event, so it remembers nothing between requests: it asks the page for a hub link whenever it starts
(`sw-needs-hub`). It stamps cross-origin isolation onto what it passes through and serves `node_modules` from the CDN.

**One service worker serves every tab.** It links each tab's root hub separately and **non-transit** (a hub link
option: nothing passes between two non-transit links), so tabs are never joined through it. debug-mcp links every open
tab the same way (non-transit), for the same reason. Every agent session on the machine shares that one debug-mcp: the
first holds the port, and a second's relays its MCP to the first's over HTTP (`/mcp`: debug-mcp's sessions.ts and
relay.ts), taking the port when the first goes.

**It gates a preview's outside calls.** A fetch or XHR a preview's page makes outside its own server, and its sockets
(shared/socket-gate.ts, in the page before anything of its own runs), are asked about; what the page loads (its scripts,
images, packages) isn't. The worker holds no policy: it asks the tab's root, which asks the bridge (preview-gate.ts),
which decides by the policy or asks a person in the preview's window (shell/preview-ask.tsx). It fails closed: a tab or
bridge that can't be reached is a refusal.

### The workspace filesystem (zen-fs)

The workbench creates a 128 MB `SharedArrayBuffer` zen-fs store (`workspace-fs.ts`) mounted at `/workspace` and hands
the buffer to a debug run in its launch (the bridge holds it). All of them read and write the same bytes under an Atomics lock.
Its size is fixed (zen-fs reads it once), and SingleBuffer takes ~2.5× the files' size: this repository's 26 MB of files
(the tree, the types in node_modules, .git, .silo) take 54 MB, and each pull adds a pack nothing collects (64 MB ran
out in a day). Bigger isn't free on paper: V8 holds only the pages written, but the browser's memory measurement counts
a SharedArrayBuffer at its size, so the workbench's memory budget sees all of it (256 MB read 395 MB against its 300).
Collecting the packs is the fix that lasts. Files persist to IndexedDB one by one, not as the buffer. The metrics plane's fill gauge
(editor-metrics.ts `workspaceFill`) reads the allocator's high-water mark, freed space included, so it overstates how
full the store is.

Shared memory tells nobody anything, so there is **one change stream** (`workspace-changes.ts`): each realm watches its
own mount's mutating store operations and reports them, batched, as `workspace.changed`. The workbench persists every
change to IndexedDB (`workspace-fs`, 500 ms debounce — it copies the path's current state, so a deleted or renamed tree
goes with it) and announces it to VS Code as a file-change event (except `.git/**`, whose writes the git watchers
cause). So a write is saved and seen the same way whoever made it: the editor's provider, isomorphic-git, the terminal,
a debug run. The architecture reports label workbench operations by caller (`vscode ·`, `direct ·`, `seed ·`,
`restore ·`, `persist ·`).

A file made on disk (a checkout, a pull, the terminal) doesn't join the TypeScript project until a language feature asks
of it: VS Code's TypeScript extension builds the watchers its browser server asks for from `Uri.file(path)`, and that
server names files by URI (`/file/ts-nul-authority/workspace/…`), so it watches nothing. Core watches for code files
made or deleted and tells the projects (ts-projects.ts, `_history.files`); the fix is the extension's path mapping in
its watcher, in the vendored build (components/monaco-vscode-api).

### The metrics plane

Beside the logs (`$sys.log`) and the architecture (`$sys.arch`), each context can publish numbers once a second on
`$sys.metrics.<source>` (observability's `reportMetrics`: named gauges, read at each sample). The workbench reports
memory by realm (`measureUserAgentSpecificMemory`, about every 30 s: it waits for a garbage collection), the
workspace's fill (read from the zen-fs superblock), its time in long animation frames, hub traffic and the origin's
storage; the shell reports its own long frames (`editor-metrics.ts`). Memory is named by realm: the editor's own by
path, and the `blob:` workers (the web worker extension host, TypeScript's servers, monaco's workers) by the
architecture probes, which put each worker's URL on its node (the workbench's architecture store,
architecture-store.ts) — a probed worker reports its own in its `hello`.

The host page reports `spans`: every context's timed spans (`→ cdn` / `← cdn (12ms)`) as rates, errors and latencies per
`source/name` — ended per second over the last 10 s, how many had an error logged inside them, p50/p95, and how many are
open — computed from the records its collector already receives, so no subsystem does anything to be measured.
debug-mcp keeps five minutes of each tab's plane: `metrics_query` summarizes any series over a window (latest, min,
max, mean, and the readings when asked). The performance suite reads the workbench's memory from it.

People see it in the status bar (extensions/insights/monitor.ts): the tab's memory, the workspace's fill, the share of
time in long frames, and while any span is failing, how many. It reads the plane once a second through the bridge's
`editor.metrics.read` (metrics-bridge.ts, which keeps a few minutes of every source), and each number's hover has its
last readings as a sparkline and what it's made of (memory by realm, failing spans by name), rather than a view of
charts to open.

**What a run costs** (workbench/run-cost.ts; the user, 2026-11-29: awareness of resource use before tests rerun on
edits). Every run goes through the workbench's run registry (runs.ts: a test file's, Run and Debug's, the terminal's
`node` and `vite`), which adds up what the editor paid while it ran and keeps it as the run's `cost` (runs.list,
`runs_list`): its time; the long animation frames the workbench had meanwhile, the part of each inside the run (time
typing waits); and the tab's memory, its peak among readings taken while it ran and the first reading after it ended,
and how much that grew from the reading before it began. The after-reading matters: a measurement waits for every realm,
so a debug worker busy interpreting holds it until the run yields, and a run gets no reading inside it however long it
is. The workbench's `runs` gauge has how many are running and the last one's cost, and the status bar's Runs item
(monitor.ts) shows its long-frame time, its hover the rest. The performance suite runs a file of 1,000 small tests in the
debugger and holds `runMs`, `runLongFramesMs` and `runGrewMB` to budgets (test/performance-budgets.json). A run itself
leaves the tab about 5 MB bigger, the same after a second and third (no leak); what writing its test file brings up is the
language services any first code file does (ESLint, cSpell, TypeScript's semantic server), so the suite lets them come up
before the run, and its readings, which don't wait for a collection, count the run's garbage too.

**Visibility: file calls.** Every boundary between the filesystems is counted, by boundary, operation and caller — calls, time,
distinct paths, bytes — as the metrics plane's `fs` gauge (shared/fs-boundaries.ts): VS Code's file service into the
workspace provider (`provider`) and the node_modules one (`node_modules`), every zen-fs store operation timed (`zenfs`,
`zenfs-local`), the write-back (`indexeddb`, and a span per flush), the change stream (`changes`), and the workers' file
calls through the bridge (`runtime-fs`, by the worker's kind), which is all of theirs: the workers' own mounts of the
store make no call. Counted, not spanned: they're thousands a second. Who asked is named by whoever calls the store
(shared/fs-caller.ts): VS Code's file service by the class past it on the call's stack (`WorkspaceSearch`,
`MainThreadFileSystem` for an extension's `workspace.fs`, `BrowserTextFileService`; read from V8's call sites, about
2 µs a call), the boot (`seed`, `restore`), the write-back (`persist`), type acquisition's probes (`has`), npm's links
(`install`), a project's writes (`project`), the terminal, and git (isomorphic-git through an fs whose promise calls are
answered by their synchronous twins, since zen-fs's await before reaching the store, past where a name holds). A call no
one named is sampled (one in 200, its stack's function names: `zenfs-unnamed`). Single calls are kept on demand, as
`editor_trace` keeps VS Code's log: Trace File Calls (workbench/fs-trace.ts) writes each, for a while, as a record in its
span and a line in the Output channel "File Calls". The standard: calls per path, who walks the tree and what the
write-back costs are answered from `metrics_query` and `logs_query` alone, without a profiler.

## Diagram — realms & channels

```mermaid
flowchart TB
  SW["Service Worker — coi-serviceworker.js<br/>stamps COOP/COEP (cross-origin isolation) · node_modules CDN resolver"]

  subgraph SHELL["Shell · top window — main.tsx renderShell() / shell.tsx"]
    S["chrome: top bar · review panel · repo load<br/>shell hub · sign-in (API tokens, never GitHub's)"]
    subgraph APP["App iframe · / — main.tsx app branch / vscode.tsx / coi.ts"]
      A["rootHub · COI bootstrap · agent tools<br/>serves workbench.init · takes project.openFiles"]
      subgraph WB["Workbench iframe · /__vscode__/host.html — workbench-entry.tsx"]
        W["monaco boot · zen-fs mounted · vscodeApi captured<br/>ATA · terminal factory · runs · tests"]
        GIT["git — browser parity for desktop's built-in git<br/>git-service · git-engine + isomorphic-git · git-review"]
      end
    end
  end

  EXT["Extension hosts — LocalProcess + LocalWebWorker<br/>bridge · tsval · eslint and cspell (their workers) · change-problems, history and capabilities (their plugins inside tsserver) · margin · notes · insights · source-control · …"]
  DW["debug-worker<br/>tsval stepping / time-travel"]
  PKG["packages/* engines — pure, bundled at build time<br/>tsval · almostnode · util/silo · editor-api · hub · observability"]

  S -.->|"loads iframe (src = self)"| A
  A -.->|"creates iframe (src = host.html)"| W

  S <-->|"hub · windowTransport — git.*, project.openFiles, git.remote"| A
  A <-->|"hub · pane-link (retargets) — workbench.init/online/save/openProject + spans"| W
  W <-->|"hub · ext event/fn bridge (wireWorkbenchHub)"| EXT

  EXT ==>|"spawns · hub (portTransport) · mailbox"| DW
  W -.->|"SharedArrayBuffer — same zen-fs"| DW

  SW -.->|"COI headers · serves all assets"| S
  PKG -.->|"bundled at build"| W
  PKG -.->|"bundled at build"| EXT
  PKG -.->|"bundled at build"| DW
```

Edge styles: **solid arrows** = live message channels; **thick arrows** = a realm spawning a worker; **dotted arrows**
= frame creation, shared-memory, service-worker serving, and build-time bundling. Nesting = iframe containment
(shell ▸ app ▸ workbench).

## Discovered, not declared

What the editor is, at run time, is discovered from the running editor rather than kept by hand, which drifts:

- **Contexts, links, messages, side channels.** Every hub announces itself and its links on `$sys.arch` (observability's
  reporter), counting each message's subject, direction, size and kind per link; probes report network requests,
  workers, window messages, `MessagePort`s and each realm's `/workspace` operations, labelled by caller.
- **Extensions, by their own API.** The build hands every bundled extension a `vscode` whose `commands` are counted
  (extensions/command-tap.ts, build/command-tap.ts); each host sends its totals to the bridge
  (`editor.arch.commands`), which reports `ext:<name>` nodes and `cmd …` edges. Commands nobody bundled registered
  belong to `ext:vscode`; an extension installed from the gallery isn't tapped.
- **Stores, by what's written.** The zen-fs probe records each read, write, create, unlink and rename in a tool's
  dot-directory, paths of one shape collapsing to one store (shared/architecture-zenfs.ts `storeShape`); the command tap
  counts `workspace.fs` the same way; the IndexedDB probe names each database.
- **Flows, by causality.** Every hub message has an `id`, and one sent while a hub runs another's handlers names it as
  its `cause`; an RPC call takes its cause when it's made, a reply names its call, and a call a queue defers names what
  it was queued for (`handlingMessage`, RpcRequestOptions' `cause`). The browser has no async context, so where the
  trace is lost, observability's `flowsOf` links a message to the last one its sender received within 50 ms, marked
  inferred.

What can't be: what never ran; intent (which way a subject may travel); a component's insides; the file and line.

Where it's read: the workbench's architecture store (workbench/architecture-store.ts), which names workers for the
metrics and is what the architecture harness watches the editor boot by (`globalThis.__architecture`); and debug-mcp's
own, which `architecture_state` answers from.

## Placement procedure

Ask, in order:

1. **Pure logic, no host deps?** → a **package / engine module** (node-testable). *e.g. `git-engine` (no vscode dep),
   `silo/policy`, `git-hunks`.*
2. **NOVEL product functionality** (desktop VS Code does *not* provide it)? → a self-contained **extension** in the
   ext host, reaching the workspace through **`vscode.workspace.fs`** (never a direct `zen-fs` import), and
   **spawning any heavy worker itself**.
   - **2b. Browser parity for a desktop built-in** (desktop provides it; we only rebuilt it for the browser — e.g.
     git)? → keep it **browser-side** (the workbench realm, or a browser-only extension). It does **not** port,
     so do not make it a portable product extension.
3. **Needs tsserver's Program / to run during type-checking?** → a **TS-plugin in the WebWorker ext host**, reusing
   tsserver's `ts`. *e.g. `history`.* (A special case of rule 2 — it ships in an extension.)
4. **Heavy or blocking** (parse, interpret, run node)? → a **worker**, async. Spawned by whoever owns it — the
   *extension* for extension functionality (portable), the workbench realm only for host-boot workers.
   *e.g. tsval's `debug-worker`.*
5. **Chrome / layout / cross-project / token custody?** → the **shell**, as a feature module (shell/feature.ts).
6. **Host-boot glue only** — things that only make sense for our monaco-vscode-api boot (the `boot()` call, mounting
   zen-fs, the terminal process factory, registering extensions)? → the **workbench realm** (`workbench-entry`). This
   is the *only* thing that legitimately lives there, because it does not port to desktop VS Code.

Then apply **Axis 2**: split the part with the fewest host deps into an **engine** and leave a thin **binding** in
the realm. If you can't node-test the logic, you probably haven't separated the engine yet.

## Worked example: git

`git-engine.ts` + `git-service.ts` are **browser parity for desktop's built-in git** (rule 2b): desktop ships the git
extension; the browser has no `git` binary, so we rebuilt git over isomorphic-git + zen-fs. The engine lives
**browser-side** (workbench realm) behind one service on the hub (`git.status`/`git.file`/`git.commit`, `git.changed`),
with three faces: VS Code's Source Control view (`extensions/source-control/`, a browser-only extension, through the
`editor.git.*` commands; a change is a file change, as its watcher sees it), the shell's GitHub-Desktop review panel
(`git-panel`), and the terminal's `git`. We do not ship it to desktop; desktop already has it. (`git-engine`'s direct
`@zenfs/core` import is fine *here* — it's browser-only.) A push (`git.push`, beside `git.branch` and `git.checkout`) is
the engine's isomorphic-git with the shell's HTTP: its requests cross as `git.remote` (shared/git-remote.ts) to the
shell, which holds the sign-in and sends them through the API's proxy (shell/git-push.ts); the shell also says who a
commit is by (`git.identity`, the signed-in GitHub user). What part of a file a commit or a discard takes is the
service's too (shared/git-hunks.ts): the panel names the changed rows it leaves out, an agent the hunks it picks, by
the ids `git.review` gives them (git-review.ts).

What it doesn't do yet, each to fix if it bites: isomorphic-git's "racy git", a rewrite of the same size within the
second it was staged going unseen (real git guards against it; the terminal's `git` test notes it); collecting the packs
a fetch brings (a fast-forwarding pull adds ~70 KB, and this repository's clone leaves the store at 36 of 128 MB; a fetch
names origin's tip as what it has, `haveRef`, so one that doesn't move the branch sends nothing again; if the store
fills, collect by repacking what's reachable, which decides how much history a workspace keeps); and a second tab that
arrives after a load ends but before its files are written back clones again (a load holds a Web Lock, shell/repo-load.tsx,
so tabs that arrive together don't: if that's seen, the load wants a signal that its write-back is done).

## The one gotcha the realms impose

Cross-origin isolation (SharedArrayBuffer) must hold in **every** nested realm. The shell → app → workbench nesting
is all same-origin, and the service worker (prod) or dev headers stamp COOP/COEP, so isolation propagates — but a
new realm (another iframe, a worker) inherits it only under those same conditions. When adding a realm, confirm
`crossOriginIsolated` there before relying on SAB/Atomics.

## A worker's globals, and its failures

A worker has only a worker's globals, and code that reads one it lacks as it loads (util's env reads `process`) fails
before anything in the worker runs. A shim at the top of the worker's entry doesn't help when the bundler shares the
module with another entry: it becomes a chunk of its own, and an entry's imports load before its own code. So a worker
whose code needs a shim gets a build of its own, with the shim on every chunk (`build.ts`: the package worker, 2b, and
the tsserver engines); and `test/worker-realms.mjs` loads every `dist/lsp` entry as it's started, in its realm (a bare
worker, or tsserver's with its `ts` handed in), and names any that can't load.

Whoever starts a worker watches it (editor-api's `./failures`: `watchWorker`): its failure to load, or an uncaught error in
it, is said once, by its name and with where it happened (`[debug-worker] couldn't load: … (…/lsp/env-….js:12)`), and
kept from going on up — unwatched, it reaches the realm that started it and that realm's starter in turn, each saying it
under its own name. An extension's bootstrap reports its module's failure the same way (`{ failed }`, with the stack).
What waits on a worker that never loaded stops waiting: a debug session ends, and the architecture harness fails the
wait in progress with the realm's reason instead of timing out.

## Extension points

What another extension can plug into: the seams editor-contrib's template (`contrib/`) uses.

**The test.** An extension point we don't use ourselves drifts (editor-contrib's interpreter once talked to the editor
through DAP custom events while tsval went around them, straight to the hub), so one is real when **our own code goes
through it**: tsval is the run contract's and the workspace runtime's user, so every run of the editor exercises what a
contributed debugger relies on, and a change that breaks one breaks ours first. Where VS Code has the extension point (a debugger, a view, a command, `contributes`), we
use VS Code's: a documented contract, other people's code already written against it, and what's contributed stays
portable to the desktop (the hub is core's, and the bridge is the one way across it).

**An extension is a folder**: its package.json, its `browser` entry, and each file its manifest's `files`
lists (npm's field), registered at that path, so it opens them as `extensionUri`'s (workbench/extensions.ts). The
editor's own load that way too, so a contributed one can ship what they do (a worker it starts, a tsserver plugin's
package) instead of inlining it. An extension from outside the editor loads by URL: the site's `extensions.json`, and
`?extension=` while one's developed.

**What an author imports** is one package, `packages/editor-api` (released like hub, on the site as
`packages/editor-api@latest.tgz`; its package.json says what each export is). editor-contrib depends on it; the bridge
and tsval import the same types. Its `Symbol.for` keys keep its old name, `run-contract`: they're how a published copy
and core find each other.

### 1. The run contract

A debugger is a runtime: what it reports goes to the run registry (what's running) and the run's effects. The events,
requests and launch configuration are editor-api's (its index.ts says what each means). tsval tells all of it through
the contract; the bridge reads every debugger's the one way (debug-events.ts), and capability-stops.ts says what each
answer at a capability stop means. What a run is (its registration, its exit code, its output and input in the
terminal) is the bridge's, for any debugger.

A debugger in another extension host (editor-contrib's) is followed by what VS Code tells every host: no tracker sees
it, so an agent doesn't see its output.

A contributed extension may use a webview (editor-contrib's Rendered view does, as VS Code's own Markdown preview does);
the editor's own views don't (a pane view instead, 4). A webview's pages and their service worker are in a folder of their
own (`__vscode__/webview/`, components/monaco-vscode-api), as that worker takes every page in its folder: beside the
workbench's it would take the workbench, whose package requests are coi-serviceworker.js's. It adds the isolation headers
to its pages, so they draw on GitHub Pages too.

### 2. The workspace runtime

What the contract can't carry: a debugger's worker reads the workspace synchronously (`require`, `readFileSync`).
**Any debugger may have it**, not just tsval: an interpreter like editor-contrib's should be able to run real programs
against the workspace. The interface is editor-api's `./runtime` (`workspaceRuntime()`, `connectRuntime`, `serve`); on a
desktop build it's Node's own `fs` and `net`.

Underneath, the port is a link into the editor's hub, so the worker stays a realm of its own: its spans, its logs and
each server's traffic (`server:<port>`) are the editor's to see. The extension's own code never joins the hub; the
bridge stays the one bridge.

**Across extension hosts.** An extension loaded from outside the editor runs in the web worker extension host, and an
extension's exports reach only its own host, so core puts the runtime in each host instead of exporting it. What handing a port across hosts meets:

- **The workspace's buffer would cross.** The web worker host's iframe is same-origin (`allow-same-origin`,
  `cross-origin-isolated`) and the host is cross-origin isolated. A `SharedArrayBuffer` posted from the workbench down
  a `MessagePort` to a worker that iframe made is the same memory both ways.
- **An extension can't open the way itself.** VS Code blocks `postMessage` for that host's extensions, so an extension
  can't send a port out. Core has to be in the worker before that, as the architecture probe is (its bootstrap runs
  first and posts a port up through the iframe, probes.ts). From there, a host's extensions share its global scope,
  and an extension posting to a worker of its own (tsval's way) isn't blocked.
- **`BroadcastChannel` is no way round:** it delivers a `SharedArrayBuffer` as `null`, even within one realm, and
  carries no ports.

#### The runtime's files, through core

A contributed debugger doesn't get the workspace's buffer. It's our storage format (zen-fs's SingleBuffer: a
second zen-fs mounting it can break the filesystem's structure, `.git` and `.silo` with it), and the bytes are below
everything the editor keeps around a file: an open editor's unsaved text, change events, the policy, the run's
effects. It gets **synchronous files through core** instead, each call answered by the bridge (runtime-fs.ts):

- **The wire.** The worker hands the bridge a small `SharedArrayBuffer` of its own, a mailbox, once. A call is the
  worker writing its request into it and waiting (`Atomics.wait`); the bridge, watching it (`Atomics.waitAsync`),
  makes the call and writes the answer back. No message a call, and one connection (the port), as before. VS Code's
  TypeScript server on the web reads its files the same way.
- **A read** is an open editor's text when it's open, else what's on disk; **a write** is the workspace's, so editors,
  Source Control and watchers see it. Paths are `/workspace`'s, failing as node's do.
- **Packages.** A package's published tarball, for one the debugger's `require` finds nothing of (the editor serves
  packages from a CDN, and type acquisition writes only their types), at the version `versions.json` pins (`.silo/`'s, or its local copy: RUNTIME-EVIDENCE.md, *Storage in git*). The
  worker unpacks it into its own memory, never the workspace's buffer, which is no place for node_modules. A package
  the policy bans is never fetched. What no CDN serves is in the workspace's node_modules already, as npm puts it
  (workbench/install.ts, run by each sync of the versions, so `npm install` is that sync): a `file:` dependency is a
  symlink to its folder, which zen-fs follows in every realm, and a tarball from anywhere but npm's registry is
  unpacked there. A folder wins over a tarball for the same name: it's the source that gets edited. TypeScript in the
  browser doesn't resolve symlinks (its host's `realpath` only normalizes a path), so the capabilities tsserver plugin
  answers `realpath` from the versions' `link`s, and a linked file has one name, its folder's.
- **The gate.** A call is the program's unless it says it's the debugger's own load (the program and what it imports,
  read-only). The program's are decided by the session's policy as tsval decides its own: allowed, skipped, or failing
  with `EACCES`; a live run makes no write. The session is the one the extension named to `connect(name, session)`,
  bound to the link, so the worker and the program in it can't run under another. The gate protects the workspace
  from the *program*, uniformly, whichever debugger runs it. It isn't a wall against the extension, which has
  `vscode.workspace.fs` like any extension.
- **Effects, kept by core.** Each program call is counted among its run's effects as it's answered, so a debugger's
  `effects` event tells only what the editor didn't see: the requests and commands it made itself.
- **From either host.** `workspaceRuntime()` finds it where core put it: in the bridge's host, the bridge's (the
  buffer included, for tsval); in the web worker host, core's (components/monaco-vscode-api/runtime.worker.ts, loaded
  by core's bootstrap before VS Code's extension host, its ports going up the port the architecture probe reports
  over), with no buffer.
- **One way to link it** (`linkRuntime`), whichever host the port comes from. The worker is named `<name>#<instance>`,
  its own id (an answer goes to that worker alone; the architecture reports count each as an instance of `<name>`), and
  the link carries only the runtime: the worker's log, architecture and metrics, its mailbox, its servers' requests
  and answers. No other service of the editor's, tsval's worker's included.

**tsval's privilege, decided.** tsval's program's calls go through the runtime's files too (almostnode over
editor-api's `./runtime-vfs`), so core is the one gate for every debugger's programs; tsval still stops and asks at a
call (a debugger's job) and gives a rule's result in a call's place. Its module loading keeps the buffer: never gated,
and a mailbox call costs ~0.5–0.7 ms (the read ~0.17 ms of it) while a run's loading makes from 2 calls (a script) to
hundreds (real packages), every live run again. Through the link instead, this repository's 46 unit test files lost 29
that didn't load at all (their packages not found) and took up to three times as long in those that load more than
their own code. So tsval, the editor's own debugger built with core's zen-fs, mounts the buffer as core runs it
(shared/workspace-runtime, shared/zenfs-vfs: the two `shared/` files the realm lint lets it import). Never a
contributed debugger's. Everything else tsval uses is a contributed debugger's too (editor-api's `connectRuntime`,
`./runtime-vfs`, `tarballUrl`), or its own (capability-calls.ts, canary.ts).

**Any extension on the observability plane**: `observeExtension(name)` joins an extension, a contributed
one too, to the editor's hub through the same link, as `ext:<name>`, for its logs and metrics alone; nothing of the
editor's services crosses. Not its console: the extension host is every extension's.

### 3. The commands an extension may run

Every command core answers that an extension may call: the list the test in *Extensions: which one, which host* holds a
feature to. A command not here is core's own, and an extension that calls one doesn't pass.

| Command | Answered by | What it is |
| --- | --- | --- |
| `editor.git.status`, `.file(path)`, `.commit(message)` | core's git (git-service.ts) | the workspace's changes (`{ files: GitFileChange[], head? }`, editor-api's `./git`: path, status, staged, unstaged; `head`, HEAD's commit), a file's HEAD text (`{ head, working }`), a commit of everything (`{ oid }`). No change event: a change is a file change, as a watcher sees it (the Source Control view refreshes so) |
| `editor.git.authorsOf(path, from, to)` | core's git (git-history.ts) | who wrote those lines, by their blame |
| `editor.capability.decide(session, choice, rule?, give?)` | the bridge (capability-stops.ts) | a capability stop answered: `choice` a `CapabilityChoice` (editor-api): allow, skip or deny for this call, this run or always; `give-once`, `give` in the call's place. What a choice means is the bridge's decider's |
| `editor.annotations.spans`, `.refer`, `.resolve`; `.classify(before, after)` | core's BABLR (workbench/bablr.ts; `classify` through the bridge's annotations.ts) | span annotations: what of a text can be annotated, a reference to a range that follows its code, where references are now; and whether a change is formatting or comments only. editor-api's `./annotations` says what each answers |
| `editor.pane.refresh(view, uri?)` | core's pane (workbench/pane-views.ts) | a pane view's content changed (4; editor-api's `refreshPane`) |
| `editor.metrics.read(since?)` | the bridge (metrics-bridge.ts) | the metrics plane's recent readings, every source's |
| `editor.nodeModules.prefetch(files)` | core's node_modules provider | the packages those files import, fetched from the CDN ahead of use; answers their names |

**Not for extensions:** `editor.arch.commands` is command-tap's (extensions/command-tap.ts), which core's build puts in
every extension it bundles, so the architecture reports see which extension registers and calls what (core's command
service can't tell which extension made a call). A contributed extension isn't tapped.

### 4. Pane views

The pane beside every editor (components/monaco-vscode-api/pane.ts) has a strip of tabs on its first line, and VS Code
has no API for anything like it. Each tab is a view an extension declares in its manifest (`contributes.paneViews`; VS
Code ignores keys it doesn't know, and core reads the manifests it registers) and provides with a command,
`<id>.paneView`, which core runs for a file and which answers with data (editor-api's `./pane`). A provider says its
content changed with `editor.pane.refresh`; commands cross extension hosts, so a provider can be in any of them,
editor-contrib's included. A provider can contribute *into* an existing view (`"into": "margin"`) rather than a tab of
its own: that's how notes and coverage add to the Margin without owning it. in-editor/pane-views.spec.mjs proves it
with an extension from outside the editor (test/fixtures/pane-view).

**Data, not DOM**, because a pane view's rows sit level with the code and move with it (view zones, wrapping), which a
webview can't follow, and the pane stays one look, whoever's view it is. Data is also what makes the second face
possible: **natively** (a desktop build has no pane), pane-native.ts draws the same content with VS Code's own
contribution points (code lenses, hints, hovers), public API only; `editor.pane.toggleNative` switches.

**Core places everything.** An item's `at` is lines in the document as it is, a span reference core resolves, or an
offset range in a text that ran, which core refers once against that text and resolves as the file changes. No provider
computes lines from a text that ran; the one way to place things on code is core's.

### 5. The capability decider

The bridge's decide.ts (extensions/bridge/capabilities) asks the policy; what the policy leaves undecided is refused,
and said once. (A preview's outside calls ask a person, in its window: extensions/bridge/preview-gate.ts.) The decider
is the seam: a contributed decider (an AI, an elicitation, a team's or CI's policy) answers instead. Not built: it waits
until a second decider needs it, and until then it stays in the bridge (`capabilities/decide.ts`, whose one caller is
runtime-fs).

### 6. VS Code's own contribution points

Where VS Code has a contract for what we'd build ourselves, we use it: Source Control, diagnostics (the ledger's drift
is History's, in Problems), configuration, debuggers, inline values at a stop; the terminal speaks shell integration.
Agent tools (app/tools/) aren't `contributes.languageModelTools`: those are tools for an agent inside VS Code (its
chat), and VS Code isn't an MCP server that hands them to one outside. Our agent is outside: debug-mcp reaches the tab
over the hub.

### A desktop build

What a desktop VS Code extension of this would meet, as the code stands: the feature extensions are hub-free and run as
they are; the run contract's layer is DAP and public API. What breaks is what the bridge reaches over the hub, because
core isn't there:

- **The workspace runtime** → Node's `fs` and `net` (2's interface); tsval's worker → `worker_threads`.
- **Core's services that are just code** (the run registry, the ledger's reading) → moved into an extension; git → VS
  Code's own.
- **The browser runtime** (the service worker, just-bash, isomorphic-git) → dropped for the real thing (the terminal,
  git).
- **Agent tools** → `languageModelTools` or an MCP server.

## The rewrite, in place

The editor is rebuilt feature by feature in this repository, not beside it (the user's decision): the secrets, deploys,
CI and configuration stay as they are, and the work is done *in the editor*, by people or by agents over debug-mcp. So
the rewrite is also how the editor becomes the place this repository is worked on: something the work needs that the
editor can't do is the editor's gap, a planned feature in the ledger, not done around the editor from a local shell.

**Reduce, then reintroduce** (the user, 2026-11-02). Not a port of one feature at a time beside the rest, and no
allowance for code not yet ported: the editor was reduced to the least it needs to be worked in, and features come back
one at a time, each with a purpose. The editor before the reduction is the `full-editor` tag, opened read-only beside the
work (*A commit beside the work*, workbench/git-refs.ts: `.refs/<name>/`, a layer over the workspace read from git's
objects). A removed feature's ledger entry is its tombstone: what it was, and the commit that removed it. A feature
comes back:
- **declared first**: its ledger entry (what it's for, its area, the ways in, paths and tests it owns), so its code is
  owned from its first commit;
- **read, not copied back**: its code at its tombstone's commit, its notes and its old tests, beside the work. Its old
  tests are what it was held to: what they reached that its new ones don't is a behaviour dropped on purpose, said so
  with its reason, or a test still missing;
- **built to the standard**: its spans as CLAUDE.md says, its whys as notes, its tests written again — each setting up
  its own state, belonging to one feature (a test across features to the one whose behaviour it states), running in the
  editor on tsval and on CI's runtime — and its zero-knowledge pass run again against its baseline.

A feature with no purpose now stays out.

**The bench does it, for any repository.** A prototype-grown repository measured, reduced to a declared core and its
features reintroduced with purpose, by a person and agents in the editor, is the product, and none of the steps is this
repository's own: the ledger, ownership and attribution are silo's (packages/silo/README.md), and the tools are any
workspace's — `.refs/` for a commit beside the work (`~stripped` for its code alone, the pass's first condition below),
*What … reaches* for what removing a way in frees (lib's `removalOf`), `silo check` for code no feature owns.

### Comments become notes

A comment, the core's or a reintroduced feature's, is:
- dropped, when it says what the code says;
- kept, when it's for a tool: `eslint-disable`, `@ts-expect-error`, a license;
- a note, when it's a why, a gotcha or a history, on the declaration or statement it sits on (*Durable annotations on
  spans* in RUNTIME-EVIDENCE.md; `pickAnchor` for the span);
- a note citing a doc, when it points at one (`FILE.md, *Section*`): a doc's section title doesn't drift, a queue
  entry's number does.

A file's header is always a note (its "what" is the feature's ledger entry). A comment becomes a note from its lightbulb
(Notes: Make This Comment a Note, extensions/notes/comments.ts): its text off the markers, on the code just below it.
A migrated note is the repository's (`.silo/notes/repository/`, the user, 2026-11-20): shared, as the comment was, an
owner of its own rather than any one person's; who wrote the comment (its lines' blame) is kept on the note.

Agents read notes where they'd have read the comments: `decisions_for` returns a file's or a name's notes beside the
ledger and the docs, `files_read` shows them beside their lines, and `files_edit` says when an edit leaves a note
without its code. A file BABLR can't parse can't hold notes, so one that doesn't is a warning in Problems, and a folder
can be checked for how much of it parses (BABLR: Check Which Files Parse…, `code_parses`, workbench/bablr.ts).

**What's self-explanatory: the zero-knowledge pass.** Per feature, a fixed set of questions: what it's for, its ways
in, what owns a given piece, why it's the way it is, what removing it takes. They're drawn from the ledger (what and
why) and the docs, which are the answers. Agents answer them through the editor's tools in three conditions:
- the code alone, comments stripped;
- the code as it is;
- the code, comments stripped, with notes through the tools.

The first against the second is what comments carry: in the baseline, only the whys (12 of 15 from the code alone,
14.5 as it is). The third against the second is whether notes lose any of it: they don't (14.5 of 15, each why the code
alone missed answered from a note). Each question the code alone gets wrong is fixed one of three ways: the code says
it (a name, a structure), a note (a why the code can't), or a doc (it spans many places). A feature's pass runs again
when it's reintroduced, against its baseline (`git show 13c9abec:.silo/zero-knowledge.json`).

**How the code looks** is written from the gaps the pass finds, each rule beside what checks it:
- **Folders are realms**: code imports only what its realm can load (ESLint's `no-restricted-imports`, per folder,
  eslint.config.js).
- **A feature registers its own ways in**, and every way in is a feature's (`silo check`, CI's `silo` job).
- **No prose comments, only the kind tools read**: what explains is a note beside its code (`notes/no-prose-comments`,
  eslint.config.js: a directive, the comment an empty block holds for `no-empty`, and one between imports that holds
  their groups apart are a tool's; the rest is a note, made from its lightbulb). packages/editor's code, not its tests.

## Workspace tools

An agent does the work in the editor, as it would on a local machine, through debug-mcp's tools (app/tools/, a folder
per family: `files_*`, `git_*`, `code_*`, `runs_*`, `editor_*`, `decisions_for`, `terminal_output` and the rest;
answered in the workbench, workspace-tools.ts and git-service.ts among them). Each mirrors something a person can do in
the editor (CLAUDE.md, *Agent tools*). What the code doesn't say:

- A save can be dropped silently: VS Code abandons a save when its code actions on save are cancelled, and
  getCodeActions cancels itself when a code action provider registers while it waits, as extensions starting up do.
  ESLint's fix saves again when it sees that cancel (`extensions/eslint/extension.ts`), and `files_edit` and `files_write`
  try again (workspace-tools.ts `applyAndSave`); another provider slow to answer could still lose one.
- Every tool answers relative to a baseline (HEAD, or its last call), with ids that chain from tool to tool, as hunk
  ids do; bounds its output and says what it left out; and says what it couldn't see (TypeScript still initializing,
  say) rather than passing an answer off as complete.
- A write or an edit is a `WorkspaceEdit`, so an open editor, undo and format on save see it as typing, then saved. A
  read is what's open in an editor (unsaved edits included), else what's on disk.
- **Refactoring is a person's** (workbench/code-refactor.ts): `code_references` is Find All References, `code_rename`
  Rename Symbol, `code_move` the Explorer's rename. A file moved in the Explorer, or by anything, keeps its imports right:
  its importers' and its own relative ones, TypeScript's `getEditsForFileRename` through history's tsserver plugin
  (`_history.fileRename`, as only a plugin can ask it in the browser), applied once the move's made and TypeScript can
  say, as VS Code's own TypeScript support does. Not before it: VS Code waits a minute at most for what a move waits on
  and then moves without it, and asks first before such an edit, and a workspace just opened can take longer than that
  to have TypeScript answer (on CI). So undo takes back the imports' edit and the move as two.
- **An experiment undoes itself** (workbench/checkpoints.ts): *Workspace: Save Checkpoint* notes every file that differs
  from HEAD, and *Workspace: Restore Checkpoint…* puts every file changed since back, as one edit undo takes back;
  `workspace_checkpoint` and `workspace_restore` are the same for agents. Not `.silo/`, the editor's own records, and not
  across a commit: that's git's to undo. A window's checkpoints go with a reload.
- **What a way in reaches is asked on it** (extensions/history/reach.ts): on a way in's registration the lightbulb offers
  *What … reaches*, and *History: What a Way In Reaches…* asks for the one at the cursor or one picked: a quick pick
  titled by the ledger's feature owning it, saying what only it reaches (what removing it frees), with every place it's
  registered, left by hand in files it shares, and named in code, tests and docs, each opening it. `code_reach` asks the
  same `history.reach`. It's lib's `removalOf` against History's reading of the program, nothing written: a person
  carries it out.
- **How a commit did in CI is in the status bar** (workbench/ci-status.ts): HEAD's GitHub Actions runs on the
  workspace's github.com origin, passed, failed (naming what) or going, asked again when HEAD changes, while a run goes,
  and a few times while a commit has none yet; hidden with no such origin. Clicking it (or *CI: How HEAD Did in CI*,
  which takes a commit too) lists each workflow's latest run and the jobs of each that didn't pass with their failed
  steps; a job opens its log up to its first error, the tests it failed first; a run opens on GitHub. The shell asks
  GitHub (`github.actions`, shell/ci.ts, github.ts `actions`) through the sign-in, or with no credential for a public
  repository and no logs, which is why it isn't polled. `ci_status` asks the same `ci.status`.
- **Scripts are an agent's alone** (workbench/script-run.ts): `script_run` runs JavaScript for counting or joining across
  files, the workspace read-only, in the capability-gated realm (no network, no `require`, nothing that writes), and
  says what it read and what it was refused. The one tool with nothing a person does to mirror, by the user's choice
  (2026-11-07): agents have no terminal, and a person's way to the same is the terminal's `node`.
- **No shell.** An agent with a shell tool used it for everything (grep, sed, `git`) and went around the editor,
  skipping the WorkspaceEdit, the hunk review and the debugger, and finding the shell's gaps instead of the editor's.
  The terminal is for people; `terminal_output` reads what it printed. What only a shell would do is a tool to write.
- `git_diff` is jsdiff's (the `diff` package) in git's format: isomorphic-git has no text diff of its own.
- `git_log`, `git_show` and `git_blame` read what this clone holds, which is shallow on the bench, and say where it ends
  (`.git/shallow`); the terminal's `git fetch --deepen=<n>` / `--unshallow` (agents' `git_fetch`, the workbench's
  `git.fetch`) fetches more. isomorphic-git has no blame, so it's built from the file's versions, newest first (the
  working tree's, then each commit that changed it): a line belongs to the newest version that has it where the next
  older one doesn't, by a line diff (shared/git-hunks.ts `blameOf`). A line every version read has is marked boundary:
  as old as the oldest version, or older.
- `editor_trace` is VS Code's own log at trace for one component, for a while (editor-state.ts `editor.trace`, the
  component's `traceLog`), forwarded into the editor's log stream as source `vscode-trace`, where `logs_query` and
  `logs_wait` read it. It captures through one more logger registered with the log service override before the services
  start (`registerAdditionalLogger`), silent outside a window: wrapping the log service reaches nothing, as it's a
  delayed instance behind a proxy.
- `decisions_for` (History's ledger.ts `history.decisions`, asked through workbench/decisions.ts) is what's been decided
  about a file or a name before it's changed: the ledger's entries that name it or whose paths hold the file or whose
  ways in name it, and each docs line naming it, under its heading, so a reason is read rather than worked out again. A
  path is matched as itself and by its file name, a name as a word.
- `runs_tests` and `runs_affected` (test-runs.ts) run test files in the debugger, one at a time as `node --test` runs
  each, and answer each test's outcome, error, a failed assertion's sides and time (RUNNING.md, *Tests*).

## Capabilities

The core of the capability IDE is **Enforce**: at run time, a debug run's real effects (files, the network, commands)
are decided per call. The static half (Detect, Resolve and Surface) is the capabilities extension and its tsserver
plugin, shown on the code rather than in panels: the findings and decisions on each call, rules from its lightbulb, and
the dependency baseline (below).

The core is pure, with no vscode, node or oxc: util/silo's policy (dispositions, rules, resource matching) and tsval's
capability-calls.ts (`classifyCall`, `shouldBreak`). The `.silo/` layout, and why its two axes are kept in separate
files (the gap between them is the signal), is editor-api's policy.ts and util/silo's layout.

**Invariants** (keep these true):

- **One classifier.** `classifyCall` is the way to decide "is this a capability, what resource." The canary uses it
  (AST first); its stand-ins carry tags only as an aliasing fallback (`const f = fetch; f(url)`), never as a second
  classifier. A new runtime uses `classifyCall` too.
- **One fs table.** Which `fs` methods read and which write is `@brianjenkins94/almostnode/fs-capabilities`, the table
  the runtime shim gates by. `classifyCall`'s matchers, the canary's stand-ins, the debug worker and decide.ts all
  derive from it, so the editor never misses a method the runtime asks about. A copy or a rename is asked about at both
  its paths (`FS_DESTINATION`: where it lands is a write).
- **One policy model.** `@brianjenkins94/util/silo/policy` is the single source of dispositions and matching (shared
  with silo); editor-api's `./policy` is the single source of `.silo/` I/O.
- **Thin interceptors.** No policy, grant store or prompt lives in an interceptor. A debug run's file calls are
  decided by the session's policy in the bridge (runtime-fs.ts, *Extension points* 2), and a package's call beyond its
  baseline by decide.ts. That keeps net, fs and exec uniform without duplicating the brain.

**A package's call** is decided at the call: trusted by the policy, made; within its baseline (the join of what the
code imports of it, while the baseline's version is the one running), made; else the editor decides (decide.ts:
redline, then the policy; what it leaves undecided isn't made, and is said once, with how to allow it: a rule in my
policy). The model is silo's README, *The model*; the order is the debug worker's (worker/package-calls.ts). A rule about a package's calls is
about that package's only, and so is an answer for the run.

### Dependency baseline

The baseline a package's call is decided against is kept by the capabilities extension (extensions/capabilities/
baseline.ts), as the project opens and as `.silo/versions.json` and its code change: what each dependency's own code can
do, read off its published tarball in a worker of the extension's (packages-worker.ts, lib's `packageCaps`), and the join,
what the members the code imports of it reach (lib's `sliceCaps`, rolldown's browser build), from each file's import
surface as the capabilities tsserver plugin reads it (`_capabilities.surface`). Kept at `.silo/baseline.json` when the
repository commits one, else its local copy; `silo.baseline` off, none is kept and the policy decides every package's call.

The server holds only the projects it has loaded, so a reading covers what's open, and grows as more loads. Each file's
surface as last read is kept beside the baseline (`.silo/local/baseline-files.json`), with the files there when it was
made that haven't been read yet: a reading of fewer files takes nothing away, a file read for the first time is the
baseline's, and only a file read before, or made since, can grow the code's use (lib's syncConsumer, its `seen`). Without
that, the editor's own repository had 169 uses "grown" a minute after its baseline was made.

What goes beyond it is said where it is, not in a view (the user, 2026-11-06): a version that grew a capability is warned on
its line in each package.json that depends on it (or in `.silo/versions.json`, for a package nothing lists), and the code's
use that reaches more on each import of it, each until the policy decides that package's calls of it; the lightbulb's
"Allow … always" or "Refuse" writes that rule in my policy (growth.ts). A nested private workspace governs itself, and is
left out. And the exceptions: what was answered at a call in runs, allowed once or refused, is said in that call's
decision (exceptions.ts), read from the runs' envelopes, which keep each run's capability calls with how each was decided
(`evidence.effects`, workbench/evidence.ts). Not yet: a workspace file's write the editor makes for a run is kept among the
run's file effects without its answer, so an answer at one isn't said.

**A call nobody's decided stops the run** on that line and asks (capability-stops.ts, `editor.capability.decide`):
allow, skip or deny, for this call, this run or always. A run nobody's watching (`runs_tests`) doesn't wait on a person:
a stop its approvals name is allowed once, and the first that isn't ends the run with its question (test-runs.ts).
