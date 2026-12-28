/**
 * Performance budgets: a real editor session in a fresh headless Chromium (architecture-harness.ts), measured —
 *
 *  - `bootMs`: the page's start to the editor being ready (its boot realms up, the extension host's bridge among them);
 *  - `typedHoverMs`: opening a TypeScript file to a hover on `useState` that has its type, from TypeScript's semantic
 *    server, as a person hovers it;
 *  - `memoryMB.<realm>`: the tab's memory by realm at idle, from the metrics plane (the workbench's memory gauge, a
 *    reading taken after the hover — measured eagerly, so it's immediate and has every realm, TypeScript's servers too);
 *  - `scriptKB.<realm>`: the script each realm loaded, by the time it's idle — decoded, as the page's resource timing
 *    has it, in each frame and worker the session reaches (the shell, the workbench, the extension host, the language
 *    servers …);
 *  - `repoLoadMs`: delivering a fixed, generated 1000-file project until its last file is in the workspace (generated,
 *    not this checkout's files, so the number doesn't drift as the repo grows).
 *
 * Each is checked against its budget in performance-budgets.json: over it fails. Against the last green run on main
 * (PERF_BASELINE, the `performance` artifact the workflow downloads), a rise past the budget's `warnAbove` share is a
 * warning, not a failure: shared runners are noisy, and a gate that flaps is worse than none. The results land in
 * $TMPDIR/performance.json (the workflow uploads it — the next run's baseline) and, in CI, the job summary.
 *
 *   node --import tsx --test test/performance.ts
 */
import assert from "node:assert/strict";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../debug-mcp/src/server";
import { alive, DEBUG_MCP_PORT, startSession } from "./architecture-harness";

const budgets = JSON.parse(fs.readFileSync(new URL("performance-budgets.json", import.meta.url)));
const results: Record<string, number> = {};
let session;
/** This checkout's debug-mcp, in-process: the page's metrics plane is read from its store (`metricsOf`), as metrics_query
 *  reads it. */
let debugMcp;

// The memory reading is measureUserAgentSpecificMemory, which Chrome's headless shell on Linux doesn't have (it throws
// "not available" — CI's runners, reproduced in Playwright's Linux image): the full Chromium build does, so that's the
// browser here. And eager: by default a reading resolves only at a garbage collection, and one taken early misses
// workers started since (TypeScript's servers — 10 realms one time, 16 the next). Eager, it's immediate and has them all.
// (`boot: false`: this suite times the boot and the first hover itself, so its session doesn't wait for every realm first.)
before(async () => {
	debugMcp = createDebugMcp({ "port": DEBUG_MCP_PORT });
	await debugMcp.whenListening;
	session = await startSession({
		"boot": false,
		"debugMcp": "external",
		"chromium": {
			"channel": "chromium",
			"args": ["--enable-blink-features=ForceEagerMeasureMemory"]
		}
	});

	// (the budgets are what ships: statements counted, as every build counts them unless COVERAGE=0 — build/coverage.ts)
	await session.page.waitForLoadState("load");
});

after(async () => {
	await report();
	await session?.close("architecture-performance"); // its architecture snapshot, beside the other suites' (not performance.json)
	await debugMcp?.close();
});

/** The workbench realm, once the editor is ready: every realm it boots up, the extension host's bridge among them. */
async function editor() {
	await session.until("the editor's boot", (seen) => [
		"shell",
		"root",
		"sw",
		"workbench",
		"bridge"
	].every((id) => alive(id)(seen)), 120_000);

	return session.workbench();
}

/** Record `value` under `name` (in the results, and the next run's baseline). */
function recorded(name, value) {
	results[name] = Math.round(value * 10) / 10;
}

/** Record `value` under `name` and hold it to its budget. */
function measured(name, value) {
	recorded(name, value);

	const budget = budgets[name];

	assert.ok(budget !== undefined, `${name} has no budget in performance-budgets.json`);
	assert.ok(value <= budget.max, `${name}: ${results[name]} is over its budget of ${budget.max}`);
}

test("boot: the page's start to the editor being ready", async () => {
	await editor();
	measured("bootMs", await session.page.evaluate(() => performance.now()));
});

test("a file's first typed hover", async () => {
	const workbench = await editor();

	// (a new workspace has no files: one of its own, with a tsconfig, so TypeScript's semantic server takes it)
	await session.request("files.write", { "path": "tsconfig.json", "content": "{ \"include\": [\"src/**/*\"] }\n" }, 30_000);
	await session.request("files.write", { "path": "src/App.ts", "content": "export function useState<T>(initial: T): [T, (next: T) => void] {\n\treturn [initial, () => undefined];\n}\n\nexport const [count, setCount] = useState(0);\n" }, 30_000);

	const start = performance.now();
	// Each change of the hover's answer, with when it came: where a slow run's time went.
	const seen = [];
	let ms = Infinity;

	await session.open("src/App.ts");

	// (the call, the file's last useState, hovered as a person hovers it: moved off and back on until its type shows)
	const token = workbench.locator(".view-lines span", { "hasText": /^useState$/u }).last();
	const hover = workbench.locator(".monaco-hover:not(.hidden)");

	while (performance.now() - start < 120_000) {
		await workbench.locator(".tab.active").first().hover();
		await token.hover();
		await hover.first().waitFor({ "timeout": 2000 }).catch(() => undefined);

		const text = await hover.first().textContent({ "timeout": 1000 }).catch(() => "") ?? "";
		const state = [
			["none", text === ""],
			[
				"loading",
				/loading/iu.test(text)
			],
			[
				"typed",
				/useState[<(]/u.test(text)
			]
		].find(([, is]) => is)?.[0] ?? "other";

		if (seen.at(-1)?.[1] !== state) {
			seen.push([
				Math.round(performance.now() - start),
				state
			]);
		}

		// The syntax server answers first with a placeholder; the type is what's being timed.
		if (state === "typed") {
			ms = performance.now() - start;

			break;
		}
	}

	console.log(`typed hover: ${seen.map(([at, state]) => `${state}@${at}ms`).join(" → ")}`);
	measured("typedHoverMs", ms);
});

test("memory by realm, at idle", async () => {
	const workbench = await editor();
	// The workbench's samples, from the metrics plane as debug-mcp keeps it (none until the tab has linked and answered).
	const samples = async () => {
		const [tab] = await debugMcp.tabs(2000).catch(() => []);

		return tab === undefined
			? []
			: debugMcp.metricsOf(tab.tab)?.read()["workbench"] ?? [];
	};

	const read = async () => (await samples()).filter((sample) => sample.values["memory.total"] !== undefined).at(-1)?.values;
	const before = (await read())?.["memory.total"];
	// What the gauge stands on, measured directly — so if no reading comes, the failure says why.
	const direct = await workbench.evaluate(async () => {
		const measure = (performance as Performance & { "measureUserAgentSpecificMemory"?: () => Promise<{ "bytes": number; "breakdown": unknown[] }> }).measureUserAgentSpecificMemory;
		const found: { "crossOriginIsolated": boolean; "api": string; "measured"?: string; "error"?: string } = { "crossOriginIsolated": globalThis.crossOriginIsolated, "api": typeof measure };

		if (typeof measure === "function") {
			try {
				const result = await Promise.race([
					measure.call(performance),
					new Promise<never>((_, reject) => {
						setTimeout(() => {
							reject(new Error("no answer in 10 s"));
						}, 10_000);
					})
				]);

				found.measured = Math.round(result.bytes / 1048576) + " MB in " + result.breakdown.length + " realms";
			} catch (error) {
				found.error = String(error);
			}
		}

		return found;
	});

	console.log("memory measurement, directly:", JSON.stringify(direct));

	// A new reading — the gauge takes one every 10 s — so one taken after the hover.
	const values = await until("a memory reading taken after the hover", async () => {
		const latest = await read();

		return latest !== undefined && latest["memory.total"] !== before
			? latest
			: undefined;
	}, {
		"timeoutMs": 120_000,
		"intervalMs": 1000,
		"sleep": (ms) => session.page.waitForTimeout(ms)
	}).catch(async (error: unknown) => {
		const gauges = [
			...new Set((await samples()).flatMap((sample) => Object.keys(sample.values)))
		];

		throw new Error((error as Error).message + " — measured directly: " + JSON.stringify(direct) + "; the workbench's gauges: " + (gauges.join(", ") || "none"));
	});

	// Every realm the reading has is recorded (the artifact shows them all); those with a budget are held to it.
	for (const [key, value] of Object.entries(values).filter(([key]) => key.startsWith("memory."))) {
		recorded("memoryMB." + key.slice("memory.".length), value);
	}

	for (const name of Object.keys(budgets).filter((budgeted) => budgeted.startsWith("memoryMB."))) {
		measured(name, results[name] ?? 0);
	}
});

// The script each realm loaded (raising one's budget is a line in this diff's budgets file).
test("script by realm, at idle", async () => {
	await editor();

	const bytes = new Map();
	// (what a realm's resource timing says its scripts were, decoded — a worker's own script is its creator's entry)
	const scripts = () => (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((entry) => entry.initiatorType === "script" || /\.m?js(?:[?#]|$)/u.test(entry.name)).reduce((total, entry) => total + (entry.decodedBodySize || 0), 0);
	const add = (realm, value) => {
		bytes.set(realm, (bytes.get(realm) ?? 0) + value);
	};

	for (const frame of session.page.frames()) {
		const url = frame.url();
		// (the shell, the workbench, the extension host's frame — not a preview's app or a webview: their code is theirs)
		const realm = frame === session.page.mainFrame()
			? "shell"
			: /\/__vscode__\/host\.html/u.test(url)
				? "workbench"
				: /webWorkerExtensionHostIframe/u.test(url)
					? "extension host frame"
					: undefined;

		if (realm !== undefined) {
			add(realm, await frame.evaluate(scripts).catch(() => 0));
		}
	}

	// (a worker by its name, as the memory reading names realms: `ExtensionHostWorker -> TS semantic server #1` is the
	// TS semantic server's, without the editor each is named with: shared/coverage.ts)
	for (const worker of session.page.workers()) {
		const named = await worker.evaluate(() => (globalThis as { "name"?: string }).name || "").catch(() => "");
		const name = named.replace(/ ?\(editor [^)]+\)/u, "");
		const realm = name === "ExtensionHostWorker"
			? "extension host"
			: name.replace(/^ExtensionHostWorker -> /u, "").replace(/ #\d+$/u, "");

		add(realm === ""
			? "worker"
			: realm, await worker.evaluate(scripts).catch(() => 0));
	}

	for (const [realm, value] of bytes) {
		recorded("scriptKB." + realm, value / 1024);
	}

	console.log("script by realm (KB):", JSON.stringify(Object.fromEntries([...bytes].map(([realm, value]) => [
		realm,
		Math.round(value / 1024)
	]))));

	for (const name of Object.keys(budgets).filter((budgeted) => budgeted.startsWith("scriptKB."))) {
		measured(name, results[name] ?? 0);
	}
});

test("loading a 1000-file project", async () => {
	const workbench = await editor();
	// Deterministic: 1000 TypeScript files, 40 directories, a couple of KB each.
	const files = Array.from({ "length": 1000 }, (_, index) => ({
		"path": `/workspace/perf/dir${index % 40}/file${index}.ts`,
		"contents": `export function f${index}(x: number): number {\n${"\treturn x + 1; // padding to a realistic size\n".repeat(40)}}\n`
	}));
	const ms = await workbench.evaluate(async (delivered) => {
		const last = delivered.at(-1).path;
		const start = performance.now();

		// (as a repository's load delivers it: shell/repo-load.tsx)
		globalThis.__architecture.hub.publish("project.openFiles", { "files": delivered, "openEditors": [] });

		while (performance.now() - start < 120_000) {
			// (the workspace's own file system: workbench/workspace-fs/index.ts)
			if (globalThis.__workspaceFs.has(last)) {
				return performance.now() - start;
			}

			await new Promise((resolve) => {
				setTimeout(resolve, 50);
			});
		}

		return Infinity;
	}, files);

	measured("repoLoadMs", ms);
});

/** Write the results, compare them with the last green run's, and — in CI — summarize them for the job. */
async function report() {
	fs.writeFileSync(path.join(fs.tmpdir(), "performance.json"), JSON.stringify(results, null, "\t"));

	let baseline = {};

	try {
		baseline = JSON.parse(fs.readFileSync(process.env["PERF_BASELINE"] ?? ""));
	} catch { /* no baseline: the first run, or a local one */ }

	const rows = [];

	for (const [name, value] of Object.entries(results)) {
		const { max, warnAbove } = budgets[name] ?? {};
		const before = baseline[name];
		const change = typeof before === "number" && before > 0
			? (value - before) / before
			: undefined;

		if (change !== undefined && warnAbove !== undefined && change > warnAbove) {
			// A GitHub annotation, from any step's output.
			console.log(`::warning title=Performance::${name} rose ${Math.round(change * 100)}% since the last green run (${before} → ${value})`);
		}

		rows.push(`| ${name} | ${value} | ${before ?? "—"} | ${change === undefined
			? "—"
			: (change >= 0
					? "+"
					: "") + Math.round(change * 100) + "%"} | ${max ?? "—"} |`);
	}

	if (process.env["GITHUB_STEP_SUMMARY"] !== undefined) {
		await fs.appendFile(process.env["GITHUB_STEP_SUMMARY"], [
			"### Performance",
			"",
			"| | now | last green | change | budget |",
			"|---|---|---|---|---|",
			...rows,
			""
		].join("\n"));
	}

	console.log(["performance:", ...rows].join("\n"));
}
