/**
 * Service or task: does a runnable keep running until it's stopped (a dev server, a watcher, anything that listens),
 * or run to completion (a build, a test run, a one-off script)? It decides how the editor runs it and shows it:
 *   • a package.json script that keeps running is a background task (extensions/running/tasks.ts), which the run
 *     picker groups as a service and offers its preview instead of a second copy;
 *   • a terminal's `node <file>` runs a task under the tsval debugger (stepping, time travel, coverage) and a service
 *     under the real runtime — a service is better run for real there; debugging one (F5, the editor's ▷) runs it
 *     under tsval, which serves its port, keeps it alive and takes the Debug Console as its stdin;
 *   • the running list (runs.ts) shows it, and a task's result when it ends.
 *
 * It's a guess from what's written — the command, the script's name, the file's source — so it's corrected by what a
 * run actually does: a task that opens a port is a service from then on (terminal/commands/node/node.ts).
 */
import { isEntry } from "@brianjenkins94/util/env";

export type Lifecycle = "service" | "task";

export interface LifecycleGuess {
	"lifecycle": Lifecycle;
	/** Why, in a few words: `runs a dev server`, `listens on a port`. */
	"reason": string;
}

/** Commands that serve or watch, whatever the script is called. (`vite build` builds; bare `vite`, `vite dev`,
 *  `vite preview` serve.) */
const SERVING_COMMANDS: [RegExp, string][] = [
	[/(?:^|[\s;&|])vite(?!\s+(?:build|optimize)\b)(?:\s|$)/u, "runs a dev server"],
	[/\b(?:next|nuxt|astro|remix|svelte-kit)\s+(?:dev|start|preview)\b/u, "runs a dev server"],
	[/\b(?:webpack|rspack)(?:-dev-server|\s+serve)\b/u, "runs a dev server"],
	[/\b(?:http-server|live-server|serve|nodemon)\b/u, "serves"],
	[/(?:^|\s)--watch(?:\s|=|$)|\b(?:tsx|tsc-watch|chokidar)\s+watch\b/u, "watches for changes"]
];

/** Script names that, by convention, start something that keeps running. */
const SERVICE_NAMES = /^(?:dev|start|serve|preview|watch)(?:[:-].*)?$/u;

/** What a file's source does that keeps a process alive. */
const SERVING_SOURCE: [RegExp, string][] = [
	[/\.listen\s*\(/u, "listens on a port"],
	[/\bcreateServer\s*\(/u, "starts a server"],
	[/\b(?:express|fastify|Koa)\s*\(\s*\)|new\s+Koa\s*\(/u, "starts a server"],
	[/new\s+WebSocketServer\s*\(/u, "starts a server"],
	[/\bsetInterval\s*\(/u, "runs on a timer"],
	[/process\.stdin\.(?:on|resume|setRawMode)\s*\(|readline\.createInterface\s*\(/u, "reads input"]
];

/** A package.json script: its command first (what it runs), then its name (what it's called). */
export function lifecycleOfScript(name: string, command: string): LifecycleGuess {
	for (const [pattern, reason] of SERVING_COMMANDS) {
		if (pattern.test(command)) {
			return { "lifecycle": "service", "reason": reason };
		}
	}

	if (SERVICE_NAMES.test(name)) {
		return { "lifecycle": "service", "reason": `"${name}" usually keeps running` };
	}

	return { "lifecycle": "task", "reason": "runs to completion" };
}

/** A script file (`node server.js`, a package's bin), by what its source does. Comments don't count. */
export function lifecycleOfSource(source: string): LifecycleGuess {
	const code = source.replaceAll(/\/\*[\s\S]*?\*\/|(?<![:"'`\\])\/\/.*$/gmu, "");

	for (const [pattern, reason] of SERVING_SOURCE) {
		if (pattern.test(code)) {
			return { "lifecycle": "service", "reason": reason };
		}
	}

	return { "lifecycle": "task", "reason": "runs to completion" };
}

/** Where a file's app is (RUNNING.md, *Apps*: an app's code runs in its page, its dev server a run): the folder of the
 *  nearest `index.html` up from it, in its own package (the search stops at a `package.json`) — when the page loads the
 *  file, or the file is a component (`.jsx`, `.tsx`) or a page's code (it uses `react-dom` or `document`). A file that's
 *  none of those is a program. `read` gives a file's text, or undefined when there's none. */
export async function appRootOf(path: string, read: (file: string) => Promise<string | undefined>): Promise<string | undefined> {
	for (let dir = path.slice(0, path.lastIndexOf("/")); dir.startsWith("/workspace"); dir = dir.slice(0, dir.lastIndexOf("/"))) {
		const html = await read(`${dir}/index.html`);

		if (html === undefined) {
			// A package with no page: its files are programs (a page further up is another package's).
			if (await read(`${dir}/package.json`) !== undefined) {
				return undefined;
			}
		} else {
			const loaded = [
				...html.matchAll(/<script\s(?:[^>]*\s)?src\s*=\s*["']([^"']+)["']/giu)
			].map(([, src]) => `${dir}/${src.replace(/^\.\//u, "")}`);
			const source = await read(path) ?? "";

			return loaded.includes(path) || /\.[jt]sx$/u.test(path) || /\breact-dom\b|\bdocument\./u.test(source)
				? dir
				: undefined;
		}
	}

	return undefined;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const script = (name, command) => lifecycleOfScript(name, command).lifecycle;

	const source = (code) => lifecycleOfSource(code).lifecycle;

	// a script that serves or watches is a service, whatever it's called
	assert.equal(script("dev", "vite"), "service");
	assert.equal(script("go", "vite --port 3000"), "service");
	assert.equal(script("preview", "vite preview"), "service");
	assert.equal(script("web", "cd web && vite"), "service");
	assert.equal(script("site", "next dev"), "service");
	assert.equal(script("types", "tsc --watch"), "service");
	assert.equal(script("api", "nodemon server.js"), "service");
	assert.equal(script("server", "tsx watch src/index.ts"), "service");

	// a script that builds, tests or checks is a task
	assert.equal(script("build", "vite build"), "task");
	assert.equal(script("build", "tsc -p ."), "task");
	assert.equal(script("test", "node --test"), "task");
	assert.equal(script("lint", "eslint ."), "task");
	assert.equal(script("ws", "npm -w packages/web run build"), "task");

	// otherwise the name decides: dev, start, serve, preview and watch keep running
	assert.equal(script("start", "node index.js"), "service");
	assert.equal(script("dev:api", "node api.js"), "service");
	assert.equal(script("hello", "node index.js"), "task");
	assert.equal(script("development-notes", "node notes.js"), "task");

	// a file that listens, serves, ticks or reads input is a service
	assert.equal(source("require('http').createServer((q, s) => s.end('hi')).listen(3000);"), "service");
	assert.equal(source("const app = express();\napp.get('/', h);"), "service");
	assert.equal(source("setInterval(() => console.log('tick'), 1000);"), "service");
	assert.equal(source("process.stdin.on('data', echo);"), "service");
	assert.equal(source("new WebSocketServer({ port: 8080 });"), "service");

	// a file that just runs is a task — and what's commented out doesn't count
	assert.equal(source("console.log(1 + 1);"), "task");
	assert.equal(source("setTimeout(() => console.log('later'), 10);"), "task");
	assert.equal(source("// server.listen(3000);\nconsole.log('no');"), "task");
	assert.equal(source("/* setInterval(tick, 1) */ run();"), "task");
	assert.equal(source("fetch('https://example.com/x').then(print);"), "task");
}
