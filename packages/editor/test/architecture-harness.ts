/**
 * Drives a real editor session in a fresh headless Chromium for the architecture tests, and reads what the workbench's
 * architecture store observed (`globalThis.__architecture` in the workbench realm — see architecture-store.ts).
 *
 * Uses the dev server at ARCH_URL (default http://localhost:5173/), starting `tsx dev.ts` if nothing answers — once for
 * a whole run when it's the run's global setup (`node --import tsx --test --test-global-setup=test/architecture-harness.ts`), else
 * once per session. Needs
 * a Chromium: Playwright's own, else CHROME_PATH, else the newest one in Playwright's browser cache. A developer's
 * own debug-mcp on :7378 is kept out (it may be an older build); `debugMcp: true` starts this checkout's instead.
 */
import type { BrowserContext } from "playwright";
import { spawn } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import { after, before } from "node:test";
import { stripVTControlCharacters } from "node:util";
import * as fs from "@brianjenkins94/util/fs";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";
import { relayWebSocket } from "@brianjenkins94/util/playwright/relay";
import { until } from "@brianjenkins94/util/until";

export const URL_UNDER_TEST = process.env["ARCH_URL"] ?? "http://localhost:5173/";
export const TIMEOUT_MS = 120_000;
/** The realms a booted editor has, and how long a session waits for them before giving up. */
const BOOT_REALMS = [
	"shell",
	"root",
	"sw",
	"workbench",
	"bridge"
];
const BOOT_TIMEOUT_MS = 90_000;

/** Where the page's debug-mcp socket (:7378) is relayed to: this checkout's debug-mcp (`debugMcp: true` starts one; with
 *  `debugMcp: "external"` the test runs its own there — e.g. in-process, to read its store). Suite files that run at the same
 *  time each want their own (`debugMcpPort`). */
export const DEBUG_MCP_PORT = 7399;

/** Where COVERAGE=1 keeps each suite file's tests' reach (below), `<suite file>.json`. */
export const REACH_DIR = path.join(fs.tmpdir(), "architecture-reach");

// COVERAGE=1 (build/coverage.ts instruments the editor's own modules, in every realm): each test's reach — the statements
// of those modules it ran, in every realm of the sessions its file started (its frames, its workers, the service
// worker), counted before and after it — written once the file's done to REACH_DIR, `{ [test]: { [file]: [[startLine,
// startCharacter, endLine, endCharacter], …] } }`, for CI's selection. Only in a suite file's own process, not the run's
// global setup's.
if (process.env["COVERAGE"] === "1" && process.env["NODE_TEST_CONTEXT"] !== undefined) {
	const { after, afterEach, beforeEach } = await import("node:test");
	/** Each module's statements, by `<realm>\0<file>\0<version>`: read once, its counts each time. */
	const statementsOf = new Map();
	const reach = {};
	let before = new Map();
	/** Each realm's counts as last read in this test: a window let go mid-test (shell/preview-windows.tsx) is read as it
	 *  goes, so what its realms ran is kept once they're gone. */
	let seen = new Map();

	/** Every instrumented module's statement counts now, in every realm of every session: asked on the coverage runtime's
	 *  channel (build/coverage.ts), which every realm of the page's origin hears — a worker a worker started too, which
	 *  Playwright doesn't list (the extension host's). Answers are taken until none has come for 2 s, or 60 s in all: a
	 *  realm blocked on the shared workspace answers nothing, and is read again next time. */
	const countsNow = async () => {
		const counts = new Map();

		for (const { page } of globalThis.__coverageSessions ?? []) {
			const answers = await page.evaluate(async (known) => {
				const channel = new BroadcastChannel("editor.coverage");
				const nonce = Math.random().toString(36).slice(2);
				const found = new Map();

				await new Promise((resolve) => {
					let quiet;
					const settle = () => {
						clearTimeout(quiet);
						quiet = setTimeout(resolve, 2000);
					};

					channel.onmessage = ({ data }) => {
						if (data?.answer === nonce && Array.isArray(data.modules)) {
							found.set(data.realm, data.modules);
							settle();
						}
					};

					channel.postMessage({ "ask": "evidence", "nonce": nonce, "known": known });
					settle();
					setTimeout(resolve, 60_000);
				});
				channel.close();

				// (a realm gone since it published: its last counts)
				for (const [realm, modules] of globalThis.__coverageKept ?? []) {
					if (!found.has(realm)) {
						found.set(realm, modules);
					}

					globalThis.__coverageKept.delete(realm);
				}

				return [...found].map(([realm, modules]) => ({ "realm": realm, "modules": modules }));
			}, [
				...statementsOf.keys()
			]).catch(() => []);

			for (const { realm, modules } of answers) {
				for (const { file, version, "counts": each, statements } of modules) {
					const key = `${realm}\0${file}\0${version}`;

					if (statements !== undefined) {
						statementsOf.set(key, statements);
					}

					counts.set(key, { "file": file, "counts": each });
				}
			}
		}

		return counts;
	};

	/** Every realm's counts now, kept in `seen`. */
	const readNow = async () => {
		for (const [key, value] of await countsNow()) {
			seen.set(key, value);
		}
	};

	globalThis.__coverageReadNow = readNow;
	beforeEach(async () => {
		before = await countsNow();
		seen = new Map();
	});
	afterEach(async (test) => {
		const ran: Record<string, Map<string, unknown>> = {};

		await readNow();

		for (const [key, { file, counts }] of seen) {
			const was = before.get(key)?.counts;
			const statements = statementsOf.get(key) ?? [];

			for (const [site, count] of counts.entries()) {
				if (count > (was?.[site] ?? 0) && statements[site] !== undefined) {
					(ran[file] ??= new Map()).set(statements[site].join(","), statements[site]);
				}
			}
		}

		reach[test.fullName] = Object.fromEntries(Object.entries(ran).map(([file, sites]) => [
			file,
			[
				...sites.values()
			]
		]));
	});
	after(async () => {
		await fs.mkdir(REACH_DIR, { "recursive": true });
		await fs.writeFile(path.join(REACH_DIR, `${path.basename(process.argv[1], ".mjs")}.json`), JSON.stringify(reach));
	});
}

/** With COVERAGE=1, `page`'s realms are read for each test's reach (above): a session's, or a page a suite opens itself. */
export function countReachOf(page, context = page.context()) {
	if (process.env["COVERAGE"] === "1") {
		(globalThis.__coverageSessions ??= new Set()).add({ "page": page, "context": context });
	}
}

async function reachable(url) {
	try {
		return (await fetch(url)).ok;
	} catch {
		return false;
	}
}

/** Spawn `command` and resolve once its output contains `ready`. */
async function startProcess(command, args, cwd, ready, { echoStdout = true, env = {} } = {}) {
	// Its own process group, so close() can stop what npx starts under it (tsx → the dev server), not just npx: an
	// orphaned dev server keeps :5173, and the next session's starts beside it on another port.
	// (through a shell on Windows, where npx is a .cmd that spawn can't start by itself)
	const child = spawn(command, args, {
		"cwd": cwd,
		"stdio": ["pipe", "pipe", "pipe"],
		"detached": true,
		"shell": process.platform === "win32",
		"env": {
			...process.env,
			...env
		}
	});

	// In CI there's no one to watch it: what the dev server / debug-mcp says is the only clue when a session won't boot.
	// (`echoStdout: false`: a stdout that's a protocol — debug-mcp's is MCP's, a JSON-RPC message per line — isn't.)
	if (process.env["CI"] !== undefined) {
		if (echoStdout) {
			child.stdout.pipe(process.stderr);
		}

		child.stderr.pipe(process.stderr);
	}

	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(command + " didn't start"));
		}, TIMEOUT_MS);
		const onData = (chunk) => {
			// Without colors stripped, Vite's "Local:" never matches where CI turns them on ("\e[1mLocal\e[22m:").
			if (stripVTControlCharacters(String(chunk)).includes(ready)) {
				clearTimeout(timer);
				resolve();
			}
		};

		child.stdout.on("data", onData);
		child.stderr.on("data", onData);
		child.on("exit", (code) => {
			reject(new Error(command + " exited: " + code));
		});
	});

	return child;
}

// ── snapshot queries ──────────────────────────────────────────────────────────────────────────────────────────

function matches(pattern, value) {
	return pattern instanceof RegExp
		? pattern.test(value)
		: pattern === value;
}

/** Every observed channel between `one` and `other` (either direction; ids or patterns). */
export function between(snapshot, one, other) {
	return snapshot.channels.filter((channel) => (matches(one, channel.a) && matches(other, channel.b)) || (matches(one, channel.b) && matches(other, channel.a)));
}

export const alive = (id) => (snapshot) => snapshot.nodes.some((node) => matches(id, node.id) && node.state === "alive");
export const hasLabel = (one, other, label) => (snapshot) => between(snapshot, one, other).some((channel) => Object.keys(channel.labels).some((name) => label.test(name)));

// ── one dev server for a whole run ────────────────────────────────────────────────────────────────────────────

/** A resource that's missing by design, not by failure: the page's icon, and the `.d.ts` candidates the editor's type
 *  loader tries (module resolution asks for files that may not exist). Not counted among the page's errors. */
const EXPECTED_MISSES = [/\/favicon\.ico$/u, /\/workspace\/node_modules\/.+\.d\.ts(?:\?|$)/u];

/** A realm that couldn't load, as its starter says it (editor-api/failures' watchWorker): `[bablr-worker] couldn't load: …`. */
const COULD_NOT_LOAD = /\[([\w-]+)\] couldn't load: /u;

/** The dev server the run's global setup started, if it had to: every suite file's sessions find it answering and use it. */
let runServer;

/** As `node --test`'s global setup: start the dev server once, before any suite file, unless one already answers. */
export async function globalSetup() {
	if (!await reachable(URL_UNDER_TEST)) {
		runServer = await startProcess("npx", ["tsx", "dev.ts"], new URL("..", import.meta.url), "Local:");
	}
}

/** As `node --test`'s global teardown: stop the dev server the setup started (one that already answered stays up). */
export async function globalTeardown() {
	try {
		if (runServer !== undefined) {
			process.kill(-runServer.pid);
		}
	} catch {
		// already gone
	}
}

/**
 * What a session that didn't boot was showing, kept as `architecture-boot-<time>.json` / `.png` in the temp folder (CI
 * uploads its `architecture-*` files when a run fails): every frame (its URL, how far it got, its first text, and whether
 * it's the workbench with its architecture view up), the service worker as Playwright and as the page see it, what the
 * page printed last, and a screenshot. Returns a few lines saying the same, for the error.
 */
async function bootDiagnostics(context, page, printed, missing) {
	const file = path.join(fs.tmpdir(), `architecture-boot-${Date.now()}`);
	const inFrame = async (frame, read) => frame.evaluate(read).catch((error) => ({ "unreadable": error.message.split("\n")[0] }));
	const frames = await Promise.all(page.frames().map(async (frame) => ({
		"url": frame.url(),
		"detached": frame.isDetached(),
		"state": await inFrame(frame, () => ({
			"readyState": document.readyState,
			"crossOriginIsolated": globalThis.crossOriginIsolated,
			"architecture": globalThis.__architecture !== undefined,
			"text": document.body?.innerText.trim().slice(0, 300) ?? null
		}))
	})));
	const serviceWorker = await inFrame(page.mainFrame(), async () => ({
		"controller": navigator.serviceWorker?.controller?.scriptURL ?? null,
		"registrations": (await navigator.serviceWorker?.getRegistrations() ?? []).map((registration) => ({
			"scope": registration.scope,
			"active": registration.active?.state ?? null,
			"installing": registration.installing?.state ?? null,
			"waiting": registration.waiting?.state ?? null
		}))
	}));
	const report = {
		"missing": missing,
		"url": page.url(),
		"workers": context.serviceWorkers().map((worker) => worker.url()),
		"serviceWorker": serviceWorker,
		"frames": frames,
		"printed": printed.slice(-60)
	};

	fs.writeFileSync(file + ".json", JSON.stringify(report, null, "\t"));
	await page.screenshot({ "path": file + ".png" }).catch(() => undefined);

	return [
		`Diagnostics: ${file}.json (and .png)`,
		`service worker: ${JSON.stringify(serviceWorker)} (Playwright sees ${report.workers.length === 0
			? "none"
			: report.workers.join(", ")})`,
		...frames.map((frame) => `frame ${frame.url || "(no url)"}${frame.detached ? " (detached)" : ""}: ${JSON.stringify(frame.state)}`),
		...printed.length === 0
			? ["the page printed nothing"]
			: [
					"the page's last lines:",
					...printed.slice(-8).map((line) => "  " + line.slice(0, 300))
				]
	].join("\n");
}

// ── the session ───────────────────────────────────────────────────────────────────────────────────────────────

// (`debugMcp`: this checkout's debug-mcp, started here, or "external", one already running; `boot: false`: don't wait for the
// editor's boot, as the performance suite times it itself)
export interface SessionOptions {
	"debugMcp"?: boolean | "external";
	"debugMcpPort"?: number;
	"chromium"?: Parameters<typeof launchChromium>[0];
	"prepare"?: (context: BrowserContext) => Promise<void> | void;
	"boot"?: boolean;
}

// What the architecture view showed over a session. A context that came and went is kept: a snapshot has only that moment's
// subscriptions, and each run's worker reports as `run`, in the place of the one before.
export function seenOver() {
	const nodes = new Map();
	const channels = new Map();
	const topology: Record<string, { "subscriptions": unknown[]; "sites": Record<string, unknown> }> = {};
	let last;

	return {
		"take": (snapshot) => {
			last = snapshot;

			for (const node of snapshot.nodes) {
				nodes.set(node.id, node);
			}

			for (const channel of snapshot.channels) {
				channels.set(channel.id, channel);
			}

			for (const [hub, { subscriptions, sites }] of Object.entries(snapshot.topology as typeof topology)) {
				const known = topology[hub] ?? { "subscriptions": [], "sites": {} };

				topology[hub] = {
					"subscriptions": [
						...new Set([...known.subscriptions, ...subscriptions])
					],
					"sites": { ...known.sites, ...sites }
				};
			}

			return snapshot;
		},
		"seen": () => ({
			...last,
			"nodes": [...nodes.values()],
			"channels": [...channels.values()],
			"topology": topology
		})
	};
}

export async function startSession(options: SessionOptions = {}) {
	const processes = [];

	if (!await reachable(URL_UNDER_TEST)) {
		processes.push(await startProcess("npx", ["tsx", "dev.ts"], new URL("..", import.meta.url), "Local:"));
	}

	const debugMcpPort = options.debugMcpPort ?? DEBUG_MCP_PORT;

	if (options.debugMcp === true) {
		// (its tools' use kept nowhere: a test's calls aren't an agent's)
		processes.push(await startProcess("npx", [
			"tsx",
			"src/bin.ts",
			"--port",
			String(debugMcpPort)
		], new URL("../../debug-mcp/", import.meta.url), "listening", {
			"echoStdout": false,
			"env": { "DEBUG_MCP_USAGE_FILE": "none" }
		}));
	}

	// (`chromium`: Playwright launch options for the browser — the performance suite's full build and eager measurement.)
	const browser = await launchChromium(options.chromium ?? {});
	// (colorScheme null: no emulated prefers-color-scheme, which would hold every frame to one; each follows its frame's
	// color-scheme, as a browser's do — a preview window's page given a colorScheme sees it: playwright-library.spec)
	const context = await browser.newContext({
		"viewport": { "width": 1400, "height": 900 },
		"colorScheme": null
	});

	if (options.debugMcp === true || options.debugMcp === "external") {
		// The page's debug-mcp socket (:7378), relayed to this checkout's debug-mcp.
		await relayWebSocket(context, /:7378/u, `ws://localhost:${debugMcpPort}`);
	} else {
		await context.routeWebSocket(/:7378/u, (route) => {
			route.close();
		});
	}

	// (`prepare`: what a test sets up on the browser context before the page loads — a route answering for the site, say.)
	await options.prepare?.(context);

	const page = await context.newPage();

	// A page that crashed, and why: Playwright says only that it did. (the error code is the system's: on Windows
	// -536870904, 0xE0000008, is out of memory, and on Linux 5 and 6 are a trap and an abort)
	const targets = await browser.newBrowserCDPSession();

	targets.on("Target.targetCrashed", ({ status, errorCode }) => {
		console.error(`[page crashed] ${status}, ${String(errorCode)}; ${String(Math.round(os.freemem() / 1048576))} MB of the machine's memory free`);
	});
	await targets.send("Target.setDiscoverTargets", { "discover": true });

	// ARCH_CPU_THROTTLE=N: the page's CPU N times slower (Chromium's throttling) — CI's slower runners, here.
	if (process.env["ARCH_CPU_THROTTLE"] !== undefined) {
		await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", {
			"rate": Number(process.env["ARCH_CPU_THROTTLE"])
		});
	}

	// COVERAGE=1: the session's realms, where each test's coverage is read (build/coverage.ts instruments them) — and a
	// window the editor lets go as a test ends (shell/preview-windows.tsx) read first, then closed, as without coverage:
	// kept open, a spec's windows were each a whole editor, and preview-prompts' three crashed the renderer.
	if (process.env["COVERAGE"] === "1") {
		countReachOf(page, context);
		// (what a realm publishes as it ends — a run's worker, before it's terminated — kept in the page's top frame, for the
		// next read)
		await page.addInitScript(() => {
			if (window === window.top) {
				const kept = new Map();
				const channel = new BroadcastChannel("editor.coverage");

				globalThis.__coverageKept = kept;
				channel.onmessage = ({ data }) => {
					if (data?.answer === "published" && Array.isArray(data.modules)) {
						kept.set(data.realm, data.modules);
					}
				};
			}
		});
		await page.exposeBinding("__countedBeforeClosing", async () => {
			await globalThis.__coverageReadNow?.();
		});
	}

	// What went wrong in the page, kept to say why when the editor doesn't boot (and printed as it happens in CI).
	const pageErrors = [];
	// What the page printed lately — the root prints every record the hub tree collects ([source] text).
	const printed = [];
	// The same, each with when it was printed: what a request that timed out says it was doing. (The bridge's file calls
	// were thousands of lines here once; they're counted now, the metrics plane's `fs`.)
	const notable = [];
	// Who hears of a realm that couldn't load: each wait in progress, which fails on it at once (failFast).
	const realmFailed = new Set<(text: string) => void>();

	page.on("pageerror", (error) => {
		pageErrors.push(error.message);

		if (process.env["CI"] !== undefined) {
			console.error("[page error]", error.message);
		}
	});
	page.on("console", (message) => {
		printed.push(message.text());

		if (printed.length > 5000) {
			printed.shift();
		}

		notable.push(`${new Date().toISOString().slice(11, 23)} ${message.text().slice(0, 300)}`);

		if (notable.length > 5000) {
			notable.shift();
		}

		if (message.type() === "error") {
			// (a resource that failed says only its status: where it was is the message's location)
			const { url } = message.location();
			const missing = message.text().startsWith("Failed to load resource");

			if (missing && EXPECTED_MISSES.some((expected) => expected.test(url))) {
				return;
			}

			const text = missing && url !== ""
				? `${message.text()}: ${url}`
				: message.text();

			pageErrors.push(text);

			if (COULD_NOT_LOAD.test(text)) {
				for (const fail of realmFailed) {
					fail(text);
				}
			}

			if (process.env["CI"] !== undefined) {
				console.error("[page console]", text);
			}
		}
	});

	await page.goto(URL_UNDER_TEST);

	let snapshot;
	const over = seenOver();
	const workbench = () => page.frames().find((frame) => frame.url().includes("/__vscode__/host.html"));

	/** Take the store's snapshot now, and keep what it's seen. */
	async function look() {
		const frame = workbench();

		if (frame === undefined || !await frame.evaluate(() => globalThis.__architecture !== undefined).catch(() => false)) {
			return undefined;
		}

		snapshot = over.take(await frame.evaluate(() => globalThis.__architecture.snapshot()));

		return snapshot;
	}

	// A look every second all session long, so a context that comes and goes between a test's own looks (a run's worker)
	// is seen all the same.
	const looking = setInterval(() => {
		void look().catch(() => undefined);
	}, 1000);

	looking.unref();
	page.on("close", () => {
		clearInterval(looking);
	});

	/**
	 * `waiting`, unless a realm says it couldn't load meanwhile: then it fails at once, saying which and why. Whatever was
	 * awaited may come from that realm (BABLR's worker that never loaded never answers), and a wait that runs out its
	 * timeout says only that it timed out.
	 */
	function failFast(what, waiting) {
		let stop;
		const failed = new Promise((_resolve, reject) => {
			stop = (text) => {
				reject(new Error(`gave up waiting for ${what}: ${text.slice(text.search(COULD_NOT_LOAD))}`));
			};

			realmFailed.add(stop);
		});

		return Promise.race([waiting, failed]).finally(() => {
			realmFailed.delete(stop);
		});
	}

	/** Poll what the store observed until `ready(snapshot)` holds. */
	async function observed(what, ready, timeoutMs = TIMEOUT_MS) {
		return failFast(what, until(what, async () => {
			const seen = await look();

			return seen !== undefined && ready(seen)
				? seen
				: undefined;
		}, {
			"timeoutMs": timeoutMs,
			"intervalMs": 500,
			"sleep": (ms) => page.waitForTimeout(ms)
		}));
	}

	/** Poll `probe` (in this process) until it's truthy, waiting the way the page does — failing fast as `observed` does. */
	function eventually(what, probe, timeoutMs = 30_000) {
		return failFast(what, until(what, probe, {
			"timeoutMs": timeoutMs,
			"intervalMs": 250,
			"sleep": (ms) => page.waitForTimeout(ms)
		}));
	}

	// Preview windows float over the workbench (they live in the shell), so drive it by keyboard from a spot they
	// never cover: the side bar's title.
	async function focusWorkbench() {
		// (its label: the middle of the title is a control in some views — Run and Debug's configuration dropdown)
		await workbench().locator(".part.sidebar .composite.title .title-label").first().click();
	}

	async function runCommand(title) {
		await page.keyboard.press("ControlOrMeta+Shift+P");
		await page.keyboard.type(title);
		// (its row, by its whole label, once the list has it: the list filters as it can, and another can rank first)
		const row = workbench().locator(".quick-input-list .monaco-list-row").filter({
			"has": workbench().locator(".label-name").getByText(title, { "exact": true })
		}).first();

		await row.waitFor({ "timeout": 15_000 }).catch(async (error: unknown) => {
			const seen = await workbench().evaluate(() => ({
				"visible": document.querySelector<HTMLElement>(".quick-input-widget")?.style.display,
				"typed": document.querySelector<HTMLInputElement>(".quick-input-box input")?.value,
				"rows": [
					...document.querySelectorAll(".quick-input-list .monaco-list-row")
				].slice(0, 5).map((each) => each.textContent),
				"active": document.activeElement?.className
			}));

			throw new Error(`${(error as Error).message.split("\n")[0]}; the palette: ${JSON.stringify(seen)}`, { "cause": error });
		});
		await row.click();
	}

	async function shutdown() {
		await browser.close();

		// In CI, the session's errors once more, each once, where the failing tests are reported: said as they happened,
		// they're spread through everything else the run printed.
		if (process.env["CI"] !== undefined && pageErrors.length > 0) {
			const counts = new Map();

			for (const text of pageErrors) {
				counts.set(text, (counts.get(text) ?? 0) + 1);
			}

			console.error(`[page errors] this session's, ${counts.size} distinct:\n` + [...counts].map(([text, count]) => `  ${count === 1
				? ""
				: `×${count} `}${text}`).join("\n"));
		}

		for (const child of processes) {
			try {
				process.kill(-child.pid);
			} catch {
				// already gone
			}
		}
	}

	// Fail fast: a session whose editor didn't boot can pass nothing. Say so once, here — the suite's `before` throws and
	// its tests fail at once — not in every test's wait: a run whose extensions didn't load sat out each test's
	// 30–120 s timeout, 23 minutes in all. (`boot: false`: the performance suite, which times the boot itself.)
	if (options.boot !== false) {
		try {
			await observed("the editor's boot", (seen) => BOOT_REALMS.every((id) => alive(id)(seen)), BOOT_TIMEOUT_MS);
		} catch {
			const missing = BOOT_REALMS.filter((id) => snapshot === undefined || !alive(id)(snapshot));
			const errors = [
				...new Set(pageErrors)
			].slice(-8);
			const diagnostics = await bootDiagnostics(context, page, printed, missing).catch((error: unknown) => `(no diagnostics: ${(error as Error).message})`);

			await shutdown();
			throw new Error(`The editor didn't boot in ${BOOT_TIMEOUT_MS / 1000} s: ${missing.join(", ")} never came up.` + (errors.length === 0
				? ""
				: "\nThe page's errors:\n  " + errors.join("\n  ")) + "\n" + diagnostics);
		}
	}

	return {
		"page": page,
		"workbench": workbench,
		/** What the page printed lately: each line as the console has it — a collected record as `[source] text`. */
		"printed": () => printed,
		/** The same, each with the time it was printed. */
		"notable": () => notable,
		"until": observed,
		"eventually": eventually,
		/** Everything seen all session: the last snapshot, with every node and channel any look saw. */
		"seen": over.seen,
		/** An RPC into the hub tree, from the workbench realm. */
		// (a request that times out says what the page was saying about runs meanwhile)
		"request": async (subject: string, data?: unknown, timeoutMs?: number) => workbench().evaluate(([sentSubject, sentData, sentTimeoutMs]) => globalThis.__architecture.request(sentSubject, sentData, sentTimeoutMs), [subject, data, timeoutMs]).catch((error: unknown) => {
			if (!(error as Error).message.includes("timed out")) {
				throw error;
			}

			const lines = notable.filter((line) => /debug|tsval|\brun|worker|error|couldn't/iu.test(line)).slice(-40);

			throw new Error(`${(error as Error).message}\nThe page's last lines about runs:\n  ${lines.join("\n  ") || "(none)"}`, { "cause": error });
		}),
		/** Type a command into a terminal: the current one, or a new one (the current may be busy with a server). */
		"terminal": async (command, { fresh = false } = {}) => {
			// The terminal is created on demand (it's off the boot path), so a session starts without one.
			const exists = await workbench().locator(".xterm").first().isVisible().catch(() => false);

			if (fresh || !exists) {
				const terminals = async () => workbench().evaluate(() => globalThis.__architecture.request("terminal.state", { "lines": 5 }, 10_000)).catch(() => []);
				const before = (await terminals()).length;

				await focusWorkbench();
				await runCommand("Terminal: Create New Terminal");
				// Its prompt, and it focused: what's typed before then goes nowhere (a fixed wait lost it, late in a loaded shard).
				await eventually("the new terminal's prompt", async () => {
					const now = await terminals();

					return now.length > before && /\$\s*$/u.test(now.at(-1).output)
						? true
						: undefined;
				}, 30_000);
				await workbench().locator(".xterm-helper-textarea").last().focus();
			} else {
				await workbench().locator(".xterm").first().click();
			}

			await page.keyboard.type(command);
			await page.keyboard.press("Enter");
		},
		/** Open a workspace file by its path, as Quick Open does, and wait for its tab. */
		"open": async (file) => {
			const name = file.slice(file.lastIndexOf("/") + 1);

			await focusWorkbench();
			await page.keyboard.press("ControlOrMeta+P");
			await page.keyboard.type(file);
			// (Enter once the file's the one chosen: the list fills as the search answers)
			await workbench().locator(".quick-input-list .monaco-list-row.focused", { "hasText": name }).first().waitFor({ "timeout": 30_000 });
			await page.keyboard.press("Enter");
			await workbench().locator(".tab.active", { "hasText": name }).first().waitFor({ "timeout": 30_000 });
		},
		/** Append a line to the end of the open editor. (Typed at the cursor — the top of the file — a comment would
		 *  land in front of the first import, and the newline after it accept a suggestion instead.) */
		"append": async (line) => {
			await page.keyboard.press("ControlOrMeta+End");
			await page.keyboard.type("\n" + line);
		},
		/** Run a command from the command palette by its title. */
		"command": async (title) => {
			await focusWorkbench();
			await runCommand(title);
		},
		"close": async (name) => {
			if (snapshot !== undefined) {
				fs.writeFileSync(path.join(fs.tmpdir(), name + ".json"), JSON.stringify(snapshot, null, "\t"));
			}

			await shutdown();
		}
	};
}

/**
 * The editor a suite file's tests share: started before them, closed after them, `name` its diagnostics' (`startSession`'s
 * `options`). What's returned stands for the session as its tests use it — `session.request(…)`, `session.page` — once
 * it's started, with `ask` (a request, 30 s) and `runTests` (test files run as runs_tests runs them) beside it.
 */
/** The lines of every JSONL file `session`'s workspace has at `pattern`, or the records of every compacted one (what silo keeps). */
export async function linesAt(session, pattern) {
	const lines = [];

	for (const file of (await session.request("files.glob", { "pattern": pattern }, 30_000)).files) {
		lines.push(...(await session.request("files.read", { "path": file, "whole": true }, 30_000)).content.split("\n").map((line) => line.slice(line.indexOf("\t") + 1)).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)));
	}

	return lines;
}

/** The runs `session`'s workspace keeps on its machine, as they were last kept, oldest first. */
export async function runsKept(session) {
	return (await linesAt(session, ".silo/local/runs/*/*.clp")).toSorted((one, other) => one.endedAt.localeCompare(other.endedAt));
}

export function sharedSession(name: string, options?: SessionOptions) {
	let session: Awaited<ReturnType<typeof startSession>>;

	before(async () => {
		// (a suite run in the editor has its session in a preview window)
		session = globalThis.__editorServe === undefined
			? await startSession(options)
			: await (await import("./in-editor/session")).startSession() as unknown as typeof session;
	});

	after(async () => {
		await session?.close(name);
	});

	const ask = async (subject: string, data?: unknown) => session.request(subject, data, 30_000);

	/** Test files run as runs_tests runs them (`tests.run`), one after another, to their end or to a call one asks about
	 *  (each file waits up to 5 minutes: workbench/tests-needed/index.ts). */
	const runTests = async (files) => session.request("tests.run", { "files": files }, 330_000);
	const helpers = { "ask": ask, "runTests": runTests };

	return new Proxy(helpers, {
		"get": function(target, key) {
			if (Object.hasOwn(target, key)) {
				return target[key];
			}

			const value = session[key];

			return typeof value === "function"
				? value.bind(session)
				: value;
		}
	}) as typeof helpers & typeof session;
}
