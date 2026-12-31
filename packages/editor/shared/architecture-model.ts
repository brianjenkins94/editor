import { matches } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

// The editor's declared architecture, which Check the Architecture holds what every context reports to (F-71). When the
// architecture changes, this changes with it.
//
// - `nodes`: the contexts there are, by id: hub ids for the contexts that carry a hub, probe ids for the rest.
// - `hubLinks`: the hub tree.
// - `subjects`: each subject family's direction, who sends it and who it's for. A family's messages may cross only the
//   tree links on the path from a sender to a receiver, that way round, and a reply back.
// - `channels`: the direct channels, each with why it isn't a hub link.

export interface NodeSpec {
	"id": string;
	"description": string;
	"observedBy": string;
	"condition"?: string;
	"hub"?: boolean;
}

// Why a channel isn't a hub link: `platform` (a protocol the browser or VS Code owns), `shared memory` or `storage` (the
// data itself is the channel), `synchronous` (it can't wait on the hub), `isolation` (it reaches realms kept off the hub),
// `bulk data` (a stream too heavy for it), or `in-realm` (plain calls within one realm).
export type ChannelReason = "platform" | "shared memory" | "storage" | "synchronous" | "isolation" | "bulk data" | "in-realm";

export interface ChannelSpec {
	// Node ids, where `*` is any run of characters.
	"a": string;
	"b": string;
	"protocol": string;
	"transport": string;
	"reason": ChannelReason;
	"description": string;
}

// `pattern` is NATS-style, a call by its method's name (`git.status` for `$rpc.call.git.status`). `from` publishes the
// event or makes the call; `to` subscribes or serves, and so sends the reply. `*` is every hub. A family with no `from`
// is served or subscribed to where nothing in the tree asks for it yet.
export interface SubjectFamily {
	"pattern": string;
	"from": string[];
	"to": string[];
}

export const nodes: NodeSpec[] = [
	{
		"id": "shell",
		"hub": true,
		"description": "The top window: project picker, top bar, the git review panel, the Run menu and the preview windows. Signs in with GitHub (shell/session.ts).",
		"observedBy": "its hub reporter and network probes"
	},
	{
		"id": "root",
		"hub": true,
		"description": "The app iframe and the root of the hub tree: bridges the service worker and debug-mcp, hosts the log collector, serves the page tools.",
		"observedBy": "its hub reporter and network probes"
	},
	{
		"id": "sw",
		"hub": true,
		"description": "The service worker, one per origin: takes every HTTP request of the pages and workers it controls and makes the upstream one itself, serving the node_modules overlay and a preview's pages, and asking capability.decide for a preview's data fetches.",
		"observedBy": "its hub reporter and network probes"
	},
	{
		"id": "workbench",
		"hub": true,
		"description": "The monaco-vscode-api boot: services, editors, the git service, the terminal, Run File and the dev servers.",
		"observedBy": "its hub reporter and network probes"
	},
	{
		"id": "bridge",
		"hub": true,
		"description": "The bridge extension's hub, in the extension host that shares the workbench's realm.",
		"observedBy": "its hub reporter"
	},
	{
		"id": "bablr",
		"hub": true,
		"description": "BABLR's workers, a pool of up to four: each parses a text into spans, keeping each parse in IndexedDB.",
		"observedBy": "its hub reporter and network probes",
		"condition": "once a text is parsed"
	},
	{
		"id": "run",
		"hub": true,
		"description": "Run File's worker: a program under tsval, its packages under almostnode, in the run host's process, on its copy of the workspace (D-51). The debugger steps it here too.",
		"observedBy": "its hub reporter and its /workspace mount",
		"condition": "while a file runs"
	},
	{
		"id": "thread",
		"hub": true,
		"description": "A worker_threads Worker a program starts: a Web Worker the run's host makes, beside Run File's worker, its file under almostnode, on the same copy of the workspace (D-27). The workbench hears it past the program that started it, which may be waiting on it (D-73).",
		"observedBy": "the workbench's link to it",
		"condition": "while a program has a thread"
	},
	{
		"id": "debug-mcp",
		"hub": true,
		"description": "The Node collector and MCP server, on ws://localhost:7378: receives $sys.log, serves its own tools and every connected tab's page tools.",
		"observedBy": "root's topology",
		"condition": "npm run debug-mcp"
	},
	{
		"id": "preview-app",
		"hub": true,
		"description": "The other end of the link by which an editor in another's preview window joins that one: a hub of its own there, which takes this one's logs, spans and metrics and asks for its page tools, and nothing else (shared/preview-app.ts).",
		"observedBy": "shell's topology",
		"condition": "in another editor's preview window"
	},
	{
		"id": "exthost:LocalProcess:0",
		"description": "The extension host that shares the workbench's realm: the bridge extension, which needs the page, and each workbench module's own (D-48).",
		"observedBy": "monaco-vscode-api's RPC probe (D-43)"
	},
	{
		"id": "exthost:LocalWebWorker:0",
		"description": "The web worker extension host: VS Code's built-in extensions and the editor's margin, history, insights and capabilities, and the workers they start, TypeScript's servers among them.",
		"observedBy": "monaco-vscode-api's RPC probe, and the probe it loads into that worker (D-43)",
		"condition": "once a web extension activates"
	},
	{
		"id": "exthost-iframe",
		"description": "The iframe VS Code starts the web worker extension host from, which hands the workbench the host's RPC port.",
		"observedBy": "monaco-vscode-api's handshake probe (D-43)",
		"condition": "once a web extension activates"
	},
	{ "id": "idb", "description": "IndexedDB: VS Code's user data, logs and storage; the workspace's write-back; BABLR's parses; the sign-in's key.", "observedBy": "the IDBObjectStore probe" },
	{ "id": "zenfs", "description": "The workspace: a zen-fs SingleBuffer store in a SharedArrayBuffer the workbench creates and Run File's worker mounts too, at /workspace.", "observedBy": "each realm's /workspace mount" },
	{ "id": "net:origin", "description": "The app's own server, the dev server or Pages.", "observedBy": "the service worker's fetch probe" },
	{ "id": "net:unpkg.com", "description": "The service worker's upstream for the node_modules overlay.", "observedBy": "the service worker's fetch probe" },
	{
		"id": "net:registry.npmjs.org",
		"description": "The workbench's dependency resolver (npm/versions.ts) and npm install: each version's own dependencies and tarball.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a project's dependencies change"
	},
	{
		"id": "net:api.deps.dev",
		"description": "The dependency resolver: every version of each dependency and when it was published.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a project's dependencies change"
	},
	{
		"id": "net:brianjenkins94.github.io",
		"description": "Tarball dependencies from Pages (npm/tarballs.ts).",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a project depends on a tarball"
	},
	{
		"id": "net:esm.sh",
		"description": "A preview's bare imports, and npm's packages for the terminal.",
		"observedBy": "the service worker's fetch probe",
		"condition": "while a preview runs"
	},
	{
		"id": "net:cdn.jsdelivr.net",
		"description": "A preview's DevTools: chobitsu and Chrome's DevTools frontend; and the files of a package a run reads (npm/disk/worker.ts).",
		"observedBy": "the service worker's fetch probe",
		"condition": "while a preview's DevTools is open, or a run reads a package's files"
	},
	{
		"id": "net:data.jsdelivr.com",
		"description": "Which files a package has, for a run that reads them (npm/disk/worker.ts).",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a run reads a package's files"
	},
	{
		"id": "net:lighter.codehike.org",
		"description": "The grammars and themes the Changes panel colours a diff with (components/diff-view).",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a diff is shown"
	},
	{
		"id": "net:www.schemastore.org",
		"description": "The JSON extension's schemas for files it knows by name, such as tsconfig.json.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when such a JSON file is opened"
	},
	{
		"id": "net:json.schemastore.org",
		"description": "The JSON extension's schemas for files it knows by name, such as tsconfig.json.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when such a JSON file is opened"
	},
	{ "id": "net:ka-f.fontawesome.com", "description": "Web Awesome's default icon library, for the shell's wa-icon elements. Whether a run reaches it is the browser cache's.", "observedBy": "the service worker's fetch probe" },
	{ "id": "net:open-vsx.org", "description": "The extension gallery.", "observedBy": "the service worker's fetch probe" },
	{
		"id": "net:api.github.com",
		"description": "Loading a public repo signed out, with no credential.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a public repo is loaded signed out"
	},
	{
		"id": "net:cors.isomorphic-git.org",
		"description": "A public repo's clone, fetch and pull, signed out: github.com's git endpoints send no CORS headers.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when a public repo is loaded or brought up to date signed out"
	},
	{
		"id": "net:editor-api-dev.brianjenkins94.workers.dev",
		"description": "packages/api's development deployment: signing in, and GitHub through its proxy.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when signing in, or signed in and loading or committing a repo"
	},
	{
		"id": "net:api.unusuallygood.dev",
		"description": "packages/api's production deployment, for editor.unusuallygood.dev.",
		"observedBy": "the service worker's fetch probe",
		"condition": "when signing in, or signed in and loading or committing a repo"
	}
];

const hubLinks: [string, string][] = [
	["shell", "root"],
	["root", "workbench"],
	["root", "sw"],
	["root", "debug-mcp"],
	["shell", "preview-app"],
	["workbench", "bridge"],
	["workbench", "bablr"],
	["workbench", "run"],
	["workbench", "thread"],
	// (an editor opened in another's page, to the page's own)
	["workbench", "workbench"]
];

const subjects: SubjectFamily[] = [
	// Observability
	{
		"pattern": "$sys.log.>",
		"from": ["*"],
		"to": ["root", "debug-mcp", "shell", "preview-app"]
	},
	{
		"pattern": "$sys.metrics.>",
		"from": ["*"],
		"to": ["debug-mcp", "shell", "preview-app"]
	},
	{
		"pattern": "$sys.backlog.log",
		"from": ["root", "shell"],
		"to": ["debug-mcp", "preview-app"]
	},
	{
		"pattern": "$sys.arch.sync",
		"from": ["workbench", "debug-mcp"],
		"to": ["*"]
	},
	{
		"pattern": "$sys.arch.>",
		"from": ["*"],
		"to": ["workbench", "debug-mcp"]
	},
	{
		"pattern": "tab.discover",
		"from": ["debug-mcp", "root", "preview-app"],
		"to": ["root", "shell"]
	},
	{
		"pattern": "tab.here",
		"from": ["root", "shell"],
		"to": ["debug-mcp", "preview-app"]
	},
	{
		"pattern": "tab.leaving",
		"from": ["root", "shell"],
		"to": ["debug-mcp", "preview-app"]
	},
	{
		"pattern": "page_tools.changed",
		"from": ["root", "shell"],
		"to": ["debug-mcp", "preview-app"]
	},
	{
		"pattern": "page_tools.*",
		"from": ["debug-mcp", "preview-app"],
		"to": ["root", "shell"]
	},
	{
		"pattern": "tool.>",
		"from": ["debug-mcp", "root", "preview-app"],
		"to": ["root", "shell"]
	},
	// (a tool's call, stopped where its code starts for the person to step)
	{
		"pattern": "tool_step.*.*",
		"from": ["debug-mcp"],
		"to": ["root", "shell"]
	},
	{
		"pattern": "agent.tools",
		"from": ["bridge"],
		"to": ["debug-mcp"]
	},
	// (what the editor has under way, for the shell's activity line, which stops one and opens what waits on the person)
	{
		"pattern": "doing",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "startup",
		"from": ["workbench", "shell"],
		"to": ["shell"]
	},
	{
		"pattern": "doing.*",
		"from": ["shell"],
		"to": ["workbench"]
	},
	// (what the person's agent is asked, as whether what a save finds is unneeded)
	{
		"pattern": "agent.ask",
		"from": ["workbench"],
		"to": ["debug-mcp"]
	},
	// (the agent pane, on a link of its own: each call as it's asked, chosen and answered, the last ones, and one held for
	// the person)
	{
		"pattern": "agent.exchange.*",
		"from": ["debug-mcp"],
		"to": ["shell"]
	},
	{
		"pattern": "agent.exchanges",
		"from": ["shell"],
		"to": ["debug-mcp"]
	},
	{
		"pattern": "agent.hold.*",
		"from": ["debug-mcp"],
		"to": ["shell"]
	},
	// (which tab this is to a linked debug-mcp, for the agent pane)
	{
		"pattern": "agent.linked",
		"from": ["root"],
		"to": ["shell"]
	},
	// (a repository's own agent tools: what they are and a call of one, asked of the workbench, and that they changed)
	{
		"pattern": "repository.tools",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "repository.tool.call",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "repository.tools.changed",
		"from": ["workbench"],
		"to": ["root"]
	},
	// (what an editor opened in this one's page asks of it: shared/lent.ts)
	{
		"pattern": "bablr.lent",
		"from": ["workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "eslint.lent",
		"from": ["workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "workspace.lent",
		"from": ["workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "architecture.violations",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "session.event",
		"from": ["root", "shell", "workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "error.reported",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "devtools.realms",
		"from": [],
		"to": ["workbench"]
	},
	{
		"pattern": "bridge.ready",
		"from": [],
		"to": ["bridge"]
	},
	// The shell, the app and the workbench
	{
		"pattern": "project.>",
		"from": ["shell"],
		"to": ["root"]
	},
	{
		"pattern": "workbench.init",
		"from": ["workbench"],
		"to": ["root"]
	},
	{
		"pattern": "workbench.online",
		"from": ["workbench"],
		"to": ["root"]
	},
	{
		"pattern": "workbench.save",
		"from": ["workbench"],
		"to": ["root"]
	},
	{
		"pattern": "workbench.openProject",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		// (a repository loaded again came back as it was left, so it may be behind GitHub: F-106)
		"pattern": "project.back",
		"from": ["workbench"],
		"to": ["shell"]
	},
	// (the file the address links to, and that it links to another: F-119)
	{
		"pattern": "link.page",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "link.changed",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "virtual.tab",
		// (Run File's worker too, so a server the program starts answers at this tab's address: D-29)
		"from": ["shell", "workbench", "run", "thread"],
		"to": ["root"]
	},
	{
		"pattern": "theme.colorScheme",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "theme.colors",
		"from": ["workbench"],
		"to": ["shell"]
	},
	// Git
	{
		"pattern": "git.status",
		"from": ["shell", "bridge", "root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.file",
		"from": ["shell", "bridge"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.commit",
		"from": ["shell", "bridge", "root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.diff",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.discard",
		"from": ["shell", "root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.review",
		"from": ["shell", "root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.branch",
		"from": ["root", "shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.checkout",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.origin",
		"from": ["shell", "workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "github.actions",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "site.fetch",
		"from": ["run", "thread"],
		"to": ["shell"]
	},
	{
		"pattern": "site.read",
		"from": ["run", "thread"],
		"to": ["shell"]
	},
	{
		"pattern": "git.log",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.show",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.blame",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.fetch",
		"from": ["root", "shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.pull",
		"from": ["root", "shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.push",
		"from": ["root", "shell", "workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.waiting",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "git.pushWaiting",
		"from": ["bridge"],
		"to": ["shell"]
	},
	{
		"pattern": "git.remote",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "git.identity",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "git.changed",
		"from": ["workbench"],
		"to": ["shell", "bridge"]
	},
	// The workspace, and what the root's page tools ask of it
	{
		"pattern": "workspace.changed",
		"from": ["workbench", "run"],
		"to": ["run", "workbench"]
	},
	{
		"pattern": "files.*",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "code.*",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "fs.trace",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "decisions.for",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "backlog.work",
		"from": ["root"],
		"to": ["workbench"]
	},
	// (the shell's Backlog pane: the records, one opened, and that they changed or the command asked for the pane)
	{
		"pattern": "backlog.list",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "backlog.open",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "backlog.changed",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "backlog.show",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "tests.*",
		"from": ["shell", "root"],
		"to": ["workbench"]
	},
	{
		"pattern": "terminal.state",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "terminal.run",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "editor.state",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "editor.problems",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "vscode.trace",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "notifications.list",
		"from": ["root"],
		"to": ["workbench"]
	},
	// Running
	{
		"pattern": "runs.list",
		"from": ["shell", "root", "bridge"],
		"to": ["workbench"]
	},
	{
		"pattern": "runs.stop",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "run.file",
		"from": ["root", "workbench"],
		"to": ["workbench"]
	},
	// (an agent driving the debugger: F-76)
	{
		"pattern": "debug.*",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "tasks.*",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "devServer.*",
		"from": [],
		"to": ["workbench"]
	},
	{
		"pattern": "playwright.run",
		"from": ["run"],
		"to": ["shell"]
	},
	{
		"pattern": "playwright.at.*",
		"from": ["shell"],
		"to": ["run"]
	},
	// BABLR
	{
		"pattern": "bablr.check",
		"from": ["root"],
		"to": ["workbench"]
	},
	{
		"pattern": "annotations.classify",
		"from": [],
		"to": ["workbench"]
	},
	{
		"pattern": "bablr.*.*",
		"from": ["workbench"],
		"to": ["bablr"]
	},
	// Previews
	{
		"pattern": "virtual.request.*.*",
		"from": ["sw"],
		"to": ["workbench", "run"]
	},
	{
		"pattern": "capability.decide.*",
		"from": ["sw"],
		"to": ["workbench"]
	},
	{
		"pattern": "playwright.routes",
		"from": ["shell"],
		"to": ["sw"]
	},
	{
		"pattern": "playwright.route.*",
		"from": ["sw"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.ask",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.show",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.open",
		"from": ["workbench", "root"],
		"to": ["shell"]
	},
	// (an agent using a preview's page: F-97)
	{
		"pattern": "preview.drive",
		"from": ["root"],
		"to": ["shell"]
	},
	// (which of a stylesheet's declarations its page shows: F-231)
	{
		"pattern": "preview.styles",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.ready",
		"from": ["workbench"],
		"to": ["shell", "workbench"]
	},
	{
		"pattern": "preview.close",
		"from": ["shell", "workbench"],
		"to": ["shell", "workbench"]
	},
	{
		"pattern": "preview.said",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "preview.failed",
		"from": ["workbench"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.restart",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "preview.hmr.*",
		"from": ["workbench"],
		"to": ["shell", "workbench"]
	},
	{
		"pattern": "preview.values.*",
		"from": ["workbench"],
		"to": ["workbench"]
	},
	{
		"pattern": "preview.profile",
		"from": ["root"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.profiled",
		"from": ["shell"],
		"to": ["workbench"]
	},
	{
		"pattern": "preview.cdp",
		"from": ["shell", "root"],
		"to": ["shell"]
	},
	{
		"pattern": "preview.cdp.event.*",
		"from": ["shell"],
		"to": ["shell"]
	}
];

// The service worker takes every request of the pages and workers it controls and makes the upstream one itself, so
// each context's HTTP goes to `sw`, and only `sw` reaches the network. WebSockets don't pass through it: debug-mcp's.
export const channels: ChannelSpec[] = [
	{
		"a": "workbench",
		"b": "worker:*",
		"protocol": "worker defined",
		"transport": "Worker.postMessage",
		"reason": "platform",
		"description": "monaco's editor workers, and the workbench's own."
	},
	{
		"a": "workbench",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "The workbench's chunks, extension files, the node_modules overlay, the extension gallery."
	},
	{
		"a": "worker:*",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "Workers loading their assets."
	},
	{
		"a": "bablr",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "BABLR's worker loading its grammars."
	},
	{
		"a": "run",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "Run File's worker loading tsval, and a program's fetches the policy allows."
	},
	{
		"a": "shell",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "GitHub repos, the API, Web Awesome's icons."
	},
	{
		"a": "sw",
		"b": "net:*",
		"protocol": "HTTP",
		"transport": "fetch",
		"reason": "platform",
		"description": "Every upstream request."
	},
	{
		"a": "shell",
		"b": "net:*",
		"protocol": "HTTP",
		"transport": "fetch, before the service worker controls the page",
		"reason": "platform",
		"description": "A first visit: the shell renders before the newly registered service worker claims the page."
	},
	{
		"a": "workbench",
		"b": "net:*",
		"protocol": "HTTP",
		"transport": "fetch, before the service worker controls the page",
		"reason": "platform",
		"description": "A first visit, as the shell's: the workbench loads its chunks and asks the extension gallery before the service worker claims its frame."
	},
	{
		"a": "workbench",
		"b": "idb",
		"protocol": "IndexedDB",
		"transport": "IDBObjectStore",
		"reason": "storage",
		"description": "VS Code's user data, logs and storage."
	},
	{
		"a": "shell",
		"b": "idb",
		"protocol": "IndexedDB",
		"transport": "IDBObjectStore (editor-session)",
		"reason": "storage",
		"description": "The sign-in's DPoP key (shell/session.ts), non-extractable, kept until sign-out."
	},
	{
		"a": "bablr",
		"b": "idb",
		"protocol": "IndexedDB",
		"transport": "IDBObjectStore (bablr)",
		"reason": "storage",
		"description": "Each parse, kept so a text is parsed once."
	},
	{
		"a": "workbench",
		"b": "channel:vscode-web-state-db-global",
		"protocol": "VS Code storage sync",
		"transport": "BroadcastChannel",
		"reason": "platform",
		"description": "VS Code's global web storage telling the editor's other tabs what changed."
	},
	{
		"a": "workbench",
		"b": "channel:vscode-web-state-db-global-shared",
		"protocol": "VS Code storage sync",
		"transport": "BroadcastChannel",
		"reason": "platform",
		"description": "VS Code's shared global web storage, the same across tabs."
	},
	{
		"a": "workbench",
		"b": "channel:vscode.indexedDB.vscode-userdata.changes",
		"protocol": "VS Code user-data sync",
		"transport": "BroadcastChannel",
		"reason": "platform",
		"description": "The user-data filesystem announcing its changes to the editor's other tabs."
	},
	{
		"a": "workbench",
		"b": "channel:editor.values.*",
		"protocol": "a run's values, as the run contract's values events (D-14)",
		"transport": "BroadcastChannel",
		"reason": "bulk data",
		"description": "Each tsval session's values, posted to the Margin in its extension host, copied once where VS Code's debug protocol writes them as JSON three times."
	},
	{
		"a": "exthost:LocalWebWorker:0",
		"b": "channel:editor.values.*",
		"protocol": "a run's values, as the run contract's values events (D-14)",
		"transport": "BroadcastChannel",
		"reason": "bulk data",
		"description": "The Margin's own channel, opened as it activates, and named to any debugger that asks (margin.valuesChannel)."
	},
	{
		"a": "*",
		"b": "channel:editor.coverage",
		"protocol": "the evidence runtime's asks and answers (shared/evidence-runtime.ts)",
		"transport": "BroadcastChannel",
		"reason": "isolation",
		"description": "What instrumented code ran, asked of every realm it runs in: a preview's page too, which is kept off the hub."
	},
	{
		"a": "*",
		"b": "channel:editor.coverage.values",
		"protocol": "a page's values (shared/values-realm.ts)",
		"transport": "BroadcastChannel",
		"reason": "bulk data",
		"description": "What a preview's page has loaded, and the values its code made in the files on screen, which it's told of on editor.coverage. Apart from that, where every realm would be given a copy: one page's whole code can make 1.7 MB a second."
	},
	{
		"a": "run",
		"b": "channel:editor.sockets.*",
		"protocol": "a page's sockets to a run's server (shared/socket-gate.ts)",
		"transport": "BroadcastChannel",
		"reason": "isolation",
		"description": "Each WebSocket a preview's page opens to a server a run serves: the page is kept off the hub. The run holds a lock of the same name while it serves, so the page hears it go."
	},
	{
		"a": "shell",
		"b": "lock:editor.repo-load*",
		"protocol": "Web Locks",
		"transport": "navigator.locks",
		"reason": "platform",
		"description": "One repo load at a time, across the instance's tabs (shell/repo-load.tsx)."
	},
	{
		"a": "workbench",
		"b": "lock:editor.run-host*",
		"protocol": "Web Locks",
		"transport": "navigator.locks",
		"reason": "platform",
		"description": "Held by the run host while it lives, and granted to the page once its process is gone (D-51)."
	},
	{
		"a": "workbench",
		"b": "lock:editor.workspace-file*",
		"protocol": "Web Locks",
		"transport": "navigator.locks",
		"reason": "platform",
		"description": "A file each tab of a workspace adds to, as a run's is, added to by one of them at a time (workbench/runs/tabs.ts, F-99)."
	},
	{
		"a": "workbench",
		"b": "lock:editor.run.*",
		"protocol": "Web Locks",
		"transport": "navigator.locks",
		"reason": "platform",
		"description": "A run being folded into its evidence, by one tab of a workspace at a time: one no tab holds was left by a tab that closed, for the next to fold (workbench/runs/index.ts, D-76)."
	},
	{
		"a": "workbench",
		"b": "zenfs",
		"protocol": "zen-fs",
		"transport": "SharedArrayBuffer (owner)",
		"reason": "shared memory",
		"description": "VS Code's file service, isomorphic-git, the terminal and silo's writes."
	},
	{
		"a": "run",
		"b": "zenfs",
		"protocol": "zen-fs",
		"transport": "SharedArrayBuffer",
		"reason": "shared memory",
		"description": "A program's reads and writes, on the run host's copy of the workspace, kept level with the workbench's (D-51)."
	},
	{
		"a": "zenfs",
		"b": "idb",
		"protocol": "IndexedDB",
		"transport": "IDBObjectStore (workspace-fs)",
		"reason": "storage",
		"description": "Writes, flushed and restored at boot."
	},
	{
		"a": "workbench",
		"b": "exthost:LocalProcess:0",
		"protocol": "VS Code's extension host RPC",
		"transport": "plain calls",
		"reason": "in-realm",
		"description": "MainThread and ExtHost proxy calls, by name, to the host in the workbench's realm."
	},
	{
		"a": "workbench",
		"b": "exthost:LocalWebWorker:0",
		"protocol": "VS Code's extension host RPC",
		"transport": "MessagePort",
		"reason": "platform",
		"description": "MainThread and ExtHost proxy calls, by name, to the web worker extension host."
	},
	{
		"a": "exthost-iframe",
		"b": "workbench",
		"protocol": "VS Code's web worker host handshake",
		"transport": "window.postMessage",
		"reason": "platform",
		"description": "The host's bootstrap, its NLS, the probe's port and the RPC port handed over."
	},
	{
		"a": "exthost:LocalWebWorker:0",
		"b": "sw",
		"protocol": "HTTP",
		"transport": "fetch, through the service worker",
		"reason": "platform",
		"description": "Extensions' files, tarballs for the dependency baseline, and what extensions fetch."
	},
	{
		"a": "exthost:LocalWebWorker:0",
		"b": "ext:*-language-features/*",
		"protocol": "worker defined",
		"transport": "Worker.postMessage",
		"reason": "platform",
		"description": "The workers built-in extensions start: TypeScript's syntax and semantic servers, the JSON language server."
	},
	{
		"a": "exthost:LocalWebWorker:0",
		"b": "ext:capabilities/packages",
		"protocol": "packages.js's",
		"transport": "Worker.postMessage",
		"reason": "platform",
		"description": "The worker that reads what a workspace's packages can reach."
	}
];

function nodeSpec(id: string): NodeSpec | undefined {
	return nodes.find((node) => node.id === id);
}

function globMatches(pattern: string, id: string): boolean {
	if (!pattern.includes("*")) {
		return pattern === id;
	}

	const escaped = pattern.split("*").map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&")).join(".*");

	return new RegExp("^" + escaped + "$", "u").test(id);
}

const hubIds = [
	...new Set(hubLinks.flat())
];

function hubOf(id: string): string | undefined {
	return hubIds.find((hub) => hub === id) ?? hubIds.find((hub) => hub.includes("*") && globMatches(hub, id));
}

function isHubLink(first: string, second: string): boolean {
	const [x, y] = [hubOf(first) ?? first, hubOf(second) ?? second];

	return hubLinks.some(([one, other]) => (one === x && other === y) || (one === y && other === x));
}

function findChannel(first: string, second: string): ChannelSpec | undefined {
	return channels.find((channel) => (globMatches(channel.a, first) && globMatches(channel.b, second)) || (globMatches(channel.a, second) && globMatches(channel.b, first)));
}

// An extension, discovered by its commands (extensions/command-tap.ts): `ext:<name>`, not a worker it started.
function isExtensionNode(id: string): boolean {
	return id.startsWith("ext:") && !id.includes("/");
}

// A store, discovered by what's written and read in it (architecture-zenfs.ts): `store:<shape>`.
function isStoreNode(id: string): boolean {
	return id.startsWith("store:");
}

type Declared = { "type": "hub" } | { "type": "channel"; "spec": ChannelSpec } | { "type": "discovered" };

function declaredBetween(first: string, second: string): Declared | undefined {
	if (isHubLink(first, second)) {
		return { "type": "hub" };
	}

	// Discovered rather than declared: between extensions is VS Code's command surface, and a store is what's written to
	// it and read from it.
	if ((isExtensionNode(first) && isExtensionNode(second)) || isStoreNode(first) || isStoreNode(second)) {
		return { "type": "discovered" };
	}

	const spec = findChannel(first, second);

	return spec === undefined
		? undefined
		: { "type": "channel", "spec": spec };
}

// A pair meeting through a medium only they use (observability draws it as one edge) is judged by either end's channel
// to the medium: a BroadcastChannel is declared as a node each end talks to.
function declaredOn(channel: { "a": string; "b": string; "medium"?: string }): Declared | undefined {
	return channel.medium === undefined
		? declaredBetween(channel.a, channel.b)
		: declaredBetween(channel.a, channel.medium) ?? declaredBetween(channel.b, channel.medium);
}

function treePath(from: string, to: string): string[] | undefined {
	const previous = new Map<string, string | null>([
		[from, null]
	]);
	const queue = [from];

	while (queue.length > 0) {
		const current = queue.shift();

		if (current === to) {
			const path = [to];
			let step = previous.get(to);

			while (step !== null && step !== undefined) {
				path.unshift(step);
				step = previous.get(step);
			}

			return path;
		}

		for (const [x, y] of hubLinks) {
			let next: string | undefined;

			if (x === current) {
				next = y;
			} else if (y === current) {
				next = x;
			}

			if (next !== undefined && !previous.has(next)) {
				previous.set(next, current);
				queue.push(next);
			}
		}
	}

	return undefined;
}

type MessageKind = "call" | "reply" | "event";

function kindOfLabel(label: string): MessageKind {
	if (label.startsWith("↩ ")) {
		return "reply";
	}

	return label.endsWith("()")
		? "call"
		: "event";
}

function expand(ids: string[]): string[] {
	return ids.includes("*")
		? hubIds
		: ids;
}

function familyAllowsHop(family: SubjectFamily, kind: MessageKind, first: string, second: string): boolean {
	const [x, y] = [
		hubOf(first),
		hubOf(second)
	];

	if (x === undefined || y === undefined) {
		return false;
	}

	const senders = expand(kind === "reply"
		? family.to
		: family.from);
	const receivers = expand(kind === "reply"
		? family.from
		: family.to);

	for (const sender of senders) {
		for (const receiver of receivers) {
			// (between two of one name, only what names it at both ends, not what goes to or from any)
			const own = family.from.includes(sender) && family.to.includes(sender) && hubLinks.some(([one, other]) => one === sender && other === sender)
				? [sender, sender]
				: [];
			const path = sender === receiver
				? own
				: treePath(sender, receiver) ?? [];

			if (path.some((hub, index) => hub === x && path[index + 1] === y)) {
				return true;
			}
		}
	}

	return false;
}

// The subject a hub traffic label stands for (`↩ git.status()` is `git.status`), or none for a control frame.
function subjectOfLabel(label: string): string | undefined {
	if (label === "hello" || label.startsWith("interest (")) {
		return undefined;
	}

	return label.replace(/^↩ /u, "").replace(/\(\)$/u, "");
}

function allowedOnLink(label: string, first: string, second: string): boolean {
	const subject = subjectOfLabel(label);

	return subject === undefined || subjects.some((family) => matches(family.pattern, subject) && familyAllowsHop(family, kindOfLabel(label), first, second));
}

export type Violation =
	| { "type": "undeclared-channel"; "a": string; "b": string }
	| { "type": "unexpected-subject"; "a": string; "b": string; "subject": string; "count": number }
	| { "type": "duplicate-peer"; "hub": string; "peer": string; "links": number }
	| { "type": "unknown-node"; "id": string };

// `hub` counts a label's messages that rode the hub: only those are subjects, the rest came from probes. `forward` and
// `backward` count them a → b and b → a; without them, a label is checked either way.
export interface ObservedChannel { "a": string; "b": string; "labels": Map<string, { "count": number; "hub"?: number; "forward"?: number; "backward"?: number }>; "medium"?: string }

export interface ObservedTopology { "links": { "peerId"?: string }[] }

// Contexts made at runtime, by id prefix: one of a kind each, so not declared one by one.
const DYNAMIC_PREFIXES = [
	"nested:",
	"worker:",
	"server:",
	"channel:",
	"lock:",
	"webview:",
	"ext:",
	"store:"
];

// A hub that links many peers of one name, each a link and not a duplicate: the service worker, which every tab of the
// origin shares, each tab's root; and a workbench, each thread a program starts, and, a page's own, that of each editor
// opened in it.
const ONE_EACH: [string, string][] = [
	["sw", "root"],
	["workbench", "thread"],
	["workbench", "workbench"]
];

function checkSubjects(channel: ObservedChannel, violations: Violation[]): void {
	for (const [label, stats] of channel.labels) {
		const subject = (stats.hub ?? 0) > 0
			? subjectOfLabel(label)
			: undefined;
		const directed = stats.forward !== undefined || stats.backward !== undefined;

		if (subject !== undefined && !directed) {
			if (!allowedOnLink(label, channel.a, channel.b) && !allowedOnLink(label, channel.b, channel.a)) {
				violations.push({
					"type": "unexpected-subject",
					"a": channel.a,
					"b": channel.b,
					"subject": subject,
					"count": stats.count
				});
			}
		} else if (subject !== undefined) {
			for (const [from, to, count] of [
				[channel.a, channel.b, stats.forward ?? 0],
				[channel.b, channel.a, stats.backward ?? 0]
			] as const) {
				if (count > 0 && !allowedOnLink(label, from, to)) {
					violations.push({
						"type": "unexpected-subject",
						"a": from,
						"b": to,
						"subject": subject,
						"count": count
					});
				}
			}
		}
	}
}

export function checkConformance(observed: { "nodes": string[]; "channels": ObservedChannel[]; "topology": Map<string, ObservedTopology> }): Violation[] {
	const violations: Violation[] = [];

	for (const channel of observed.channels) {
		const declared = declaredOn(channel);

		if (declared === undefined) {
			violations.push({ "type": "undeclared-channel", "a": channel.a, "b": channel.b });
		} else if (declared.type === "hub") {
			checkSubjects(channel, violations);
		}
	}

	for (const [hub, snapshot] of observed.topology) {
		const peers = new Map<string, number>();

		for (const link of snapshot.links) {
			if (link.peerId !== undefined) {
				peers.set(link.peerId, (peers.get(link.peerId) ?? 0) + 1);
			}
		}

		for (const [peer, links] of peers) {
			if (links > 1 && !ONE_EACH.some(([shared, each]) => shared === hub && each === peer)) {
				violations.push({
					"type": "duplicate-peer",
					"hub": hub,
					"peer": peer,
					"links": links
				});
			}
		}
	}

	for (const id of observed.nodes) {
		if (!DYNAMIC_PREFIXES.some((prefix) => id.startsWith(prefix)) && nodeSpec(id) === undefined) {
			violations.push({ "type": "unknown-node", "id": id });
		}
	}

	return violations;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const fs = await import("@brianjenkins94/util/fs");
	const path = await import("node:path");

	// What the editor reports when it conforms: hub messages along their families' paths, each their way round, probed
	// channels it declares, discovered stores and extensions, contexts it knows or makes at runtime.
	const hubLabels = (...names: string[]) => new Map(names.map((name) => [
		name,
		{ "count": 1, "hub": 1 }
	]));
	const conforming: ObservedChannel[] = [
		{
			"a": "shell",
			"b": "root",
			"labels": hubLabels("hello", "interest (sub)", "tasks.run()", "$sys.log.shell")
		},
		{
			"a": "root",
			"b": "workbench",
			"labels": new Map([
				[
					"tasks.run()",
					{
						"count": 2,
						"hub": 2,
						"forward": 2,
						"backward": 0
					}
				],
				[
					"↩ tasks.run()",
					{
						"count": 2,
						"hub": 2,
						"forward": 0,
						"backward": 2
					}
				]
			])
		},
		{
			"a": "workbench",
			"b": "bablr",
			"labels": hubLabels("bablr.1.refer()", "↩ bablr.1.refer()")
		},
		{
			"a": "workbench",
			"b": "workbench",
			"labels": hubLabels("eslint.lent()", "↩ eslint.lent()", "workspace.changed")
		},
		{
			"a": "workbench",
			"b": "run",
			"labels": new Map([
				[
					"virtual.request.tab-1.5173()",
					{
						"count": 1,
						"hub": 1,
						"forward": 1,
						"backward": 0
					}
				]
			])
		},
		{
			"a": "run",
			"b": "zenfs",
			"labels": new Map([
				[
					"program · read",
					{ "count": 4 }
				]
			])
		},
		{
			"a": "workbench",
			"b": "store:.silo/runs/<file>.jsonl",
			"labels": new Map([
				[
					"direct · write",
					{ "count": 1 }
				]
			])
		},
		{
			"a": "ext:capabilities",
			"b": "ext:vscode",
			"labels": new Map([
				[
					"cmd editor.capability.policy",
					{ "count": 1 }
				]
			])
		},
		{
			"a": "workbench",
			"b": "thread",
			"medium": "channel:editor.coverage",
			"labels": new Map([
				[
					"message",
					{ "count": 3 }
				]
			])
		}
	];

	assert.deepEqual(checkConformance({
		"nodes": [
			"shell",
			"root",
			"workbench",
			"bablr",
			"run",
			"zenfs",
			"worker:TextMateWorker",
			"store:.silo/runs/<file>.jsonl"
		],
		"channels": conforming,
		"topology": new Map([
			[
				"root",
				{
					"links": [
						{ "peerId": "shell" },
						{ "peerId": "workbench" }
					]
				}
			],
			// (two tabs: the service worker links each one's root)
			[
				"sw",
				{
					"links": [
						{ "peerId": "root" },
						{ "peerId": "root" }
					]
				}
			]
		])
	}), []);

	// And each thing Check the Architecture shows: a channel it doesn't declare, a subject the wrong way round or where
	// none of its senders and receivers are, a hub linked twice to one peer, a context it doesn't know.
	assert.deepEqual(checkConformance({
		"nodes": ["workbench", "mystery"],
		"channels": [
			{
				"a": "bablr",
				"b": "run",
				"labels": new Map()
			},
			{
				"a": "workbench",
				"b": "workbench",
				"labels": hubLabels("files.write()", "$sys.arch.sync")
			},
			{
				"a": "root",
				"b": "workbench",
				"labels": new Map([
					[
						"tasks.run()",
						{
							"count": 3,
							"hub": 3,
							"forward": 2,
							"backward": 1
						}
					]
				])
			},
			{
				"a": "workbench",
				"b": "bablr",
				"labels": hubLabels("git.status()")
			},
			{
				"a": "workbench",
				"b": "thread",
				"medium": "channel:mystery",
				"labels": new Map([
					[
						"message",
						{ "count": 1 }
					]
				])
			}
		],
		"topology": new Map([
			[
				"workbench",
				{
					"links": [
						{ "peerId": "bablr" },
						{ "peerId": "bablr" }
					]
				}
			]
		])
	}), [
		{ "type": "undeclared-channel", "a": "bablr", "b": "run" },
		{
			"type": "unexpected-subject",
			"a": "workbench",
			"b": "workbench",
			"subject": "files.write",
			"count": 1
		},
		{
			"type": "unexpected-subject",
			"a": "workbench",
			"b": "workbench",
			"subject": "$sys.arch.sync",
			"count": 1
		},
		{
			"type": "unexpected-subject",
			"a": "workbench",
			"b": "root",
			"subject": "tasks.run",
			"count": 1
		},
		{
			"type": "unexpected-subject",
			"a": "workbench",
			"b": "bablr",
			"subject": "git.status",
			"count": 1
		},
		{ "type": "undeclared-channel", "a": "workbench", "b": "thread" },
		{
			"type": "duplicate-peer",
			"hub": "workbench",
			"peer": "bablr",
			"links": 2
		},
		{ "type": "unknown-node", "id": "mystery" }
	]);

	// Every subject the source names, served, asked, published or subscribed to, is declared: one added without its
	// family is found here, before anything runs. Only that it's declared, not which way it goes: which context a file
	// runs in isn't in its text. A module's inline test is left out, as it never runs in the editor.
	const packages = path.join(import.meta.dirname, "../..");
	const sources = [
		"editor/**/*.{ts,tsx,js,mjs}",
		"observability/src/**/*.ts",
		"hub/src/**/*.ts",
		"debug-mcp/src/**/*.ts",
		"editor-api/src/**/*.ts"
	];
	const texts = new Map<string, string>();

	for await (const file of fs.glob(sources, {
		"cwd": packages,
		"exclude": (name: string) => /(?:^|[\\/])(?:node_modules|dist|test|demo|\.[^\\/]+)$/u.test(name) || name.endsWith(".d.ts")
	})) {
		const text = fs.readFileSync(path.join(packages, file));
		const entry = text.indexOf("if (isEntry(import.meta))");

		texts.set(file, entry === -1
			? text
			: text.slice(0, entry));
	}

	// String constants a subject may be built from (`ARCH_SUBJECT + "." + id`): a name given two values is no help.
	const constants = new Map<string, string | undefined>();

	for (const text of texts.values()) {
		for (const [, name, value] of text.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = "([^"]*)"/gu)) {
			constants.set(name, constants.has(name) && constants.get(name) !== value
				? undefined
				: value);
		}
	}

	// A subject expression's value: literals and known constants as they are, anything else one token (`*`).
	const valueOf = (expression: string): string => expression.split(/\s*\+\s*/u).map(function(part) {
		const literal = /^(["'])(.*)\1$/u.exec(part) ?? /^`(.*)`$/u.exec(part);

		if (literal !== null) {
			return literal.at(-1).replaceAll(/\$\{\s*([A-Z][A-Z0-9_]*)\s*\}/gu, (whole, name: string) => constants.get(name) ?? "*").replaceAll(/\$\{[^}]*\}/gu, "*");
		}

		return constants.get(part) ?? "*";
	}).join("").split(".").map((token) => (token.includes("*") && token !== "*"
		? "*"
		: token)).join(".");
	const undeclared: string[] = [];
	let named = 0;

	for (const [file, text] of texts) {
		for (const match of text.matchAll(/\b(?:serve\(\s*[\w.]+\s*,|\.(?:request|publish|subscribe)\()\s*((?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|[A-Za-z_$][\w$.]*)(?:\s*\+\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|[A-Za-z_$][\w$.]*))*)\s*[,)]/gu)) {
			const line = text.slice(text.lastIndexOf("\n", match.index) + 1, match.index).trim();
			const subject = valueOf(match[1]);

			// Not prose, nor a subject that is all variable (a helper passing its caller's on, as hub's requests carry
			// any call on `$rpc.call.<name>` and its reply on `$rpc.reply.<id>`).
			if (!line.startsWith("*") && !line.startsWith("//") && !subject.replace(/^\$rpc\.(?:call|reply)\./u, "").split(".").every((token) => token === "*")) {
				named += 1;

				if (!subjects.some((family) => matches(family.pattern, subject))) {
					undeclared.push(`${subject} (${file}:${String(text.slice(0, match.index).split("\n").length)})`);
				}
			}
		}
	}

	assert.ok(named > 100, `The scan found the source's subjects (${String(named)}).`);
	assert.deepEqual(undeclared, [], "Declare each in architecture-model.ts's subjects, with who sends it and who it's for.");
}
