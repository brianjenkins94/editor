# almostnode

Node.js's built-ins and `require` in the browser, so a program's packages run in the editor. Upstream is
[macaly/almostnode](https://github.com/macaly/almostnode), forked at `6ab61f3` and cut back to what the editor uses. Its
record is F-41 (`.backlog/features/F-41 - almostnode.json`).

## What's kept

- **The runtime** (`runtime.ts`, `almostnode/runtime`): `require` over a filesystem, with a shim for each Node
  built-in in `shims/`. `requireFrom(file)` gives what that file's `require` would.
- **The virtual filesystem** (`virtual-fs.ts`): an in-memory one. A runtime given none reads the disk itself, through
  `@brianjenkins94/util/fs`, which in the editor is the workspace.
- **The server bridge** (`server-bridge.ts`): a service worker that hands a page's requests to a server the program
  started.
- **The Vite dev server** (`frameworks/vite-dev-server.ts`): serves a program's page with hot reload.
- **The instrumenter** (`frameworks/instrument.ts`, `almostnode/instrument`): adds a counter to each statement of a
  module as it's compiled, so a run can say which code it ran.

Upstream's demos, Next.js support, npm installs and `createContainer` are cut.

## How the editor uses it

- **Run File** (`packages/editor/run/`) steps the program's own files in tsval, in a worker of its own (D-3). What they
  import from a package or a built-in runs here: tsval's `load` is `requireFrom(from)(specifier)` on a `Runtime` in
  that worker, started with `argv` `["node", <file>]`. With `process.getBuiltinModule`, that's what util's `isEntry`
  reads, so a module Run File runs runs its inline tests.
- **The editor's build** (`packages/editor/build/coverage.ts`) instruments the editor's own code as Vite bundles it, so the
  editor's own runs say what ran.

## Where it differs from upstream

- An ES module, JavaScript's or TypeScript's, runs as TypeScript's CommonJS emit, with its `isEntry` block dropped:
  an imported module is never the entry.
- `.` and `..` resolve as relative paths, as Node resolves them.
- `child_process` fails with `ENOSYS`, since nothing can be spawned in the editor.
- A runtime takes `argv`, and its process has `getBuiltinModule` (Node 22.3's), so util's `isEntry` answers as Node's would.
- It's linted as the rest of the editor is, with nothing ignored.

## License

MIT, upstream's: `LICENSE`.
