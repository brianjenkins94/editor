/**
 * Performance budgets: a real editor session in a fresh headless Chromium (architecture-harness.mjs), measured —
 *
 *  - `bootMs`: the page's start to the editor being ready;
 *  - `typedHoverMs`: opening the demo's App.tsx to a hover on `useState` that has its type;
 *  - `memoryMB.<realm>`: the tab's memory by realm at idle, from the metrics plane (the workbench's memory gauge, a
 *    reading taken after the hover — measured eagerly, so it's immediate and has every realm, TypeScript's servers too);
 *  - `scriptKB.<realm>`: the script each realm loaded, by the time it's idle — decoded, as the page's resource timing
 *    has it, in each frame and worker the session reaches (the shell, the workbench, the extension host, the language
 *    servers …): the feature ledger's realm budgets (packages/silo/README.md, *The feature ledger*: "Budgets");
 *  - `repoLoadMs`: delivering a fixed, generated 1000-file project until its last file is in the workspace (generated,
 *    not this checkout's files, so the number doesn't drift as the repo grows).
 *
 * Each is checked against its budget in performance-budgets.json: over it fails. Against the last green run on main
 * (PERF_BASELINE, the `performance` artifact the workflow downloads), a rise past the budget's `warnAbove` share is a
 * warning, not a failure: shared runners are noisy, and a gate that flaps is worse than none. The results land in
 * $TMPDIR/performance.json (the workflow uploads it — the next run's baseline) and, in CI, the job summary.
 *
 *   node --test test/performance.mjs
 */
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../debug-mcp/src/server.ts";
import { DEBUG_MCP_PORT, startSession } from "./architecture-harness.mjs";

const budgets = JSON.parse(fs.readFileSync(new URL("performance-budgets.json", import.meta.url)));
const results = {};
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
	session = await startSession({ "boot": false, "debugMcp": "external", "chromium": { "channel": "chromium", "args": ["--enable-blink-features=ForceEagerMeasureMemory"] } });

	// (the budgets are what ships: statements counted, as every build counts them unless COVERAGE=0 — build/coverage.ts)
	await session.page.waitForLoadState("load");
});

after(async () => {
	report();
	await session?.close("architecture-performance"); // its architecture snapshot, beside the other suites' (not performance.json)
	await debugMcp?.close();
});

/** The workbench realm, once the editor is ready. */
async function editor() {
	const workbench = await until("the workbench", async () => {
		const frame = session.workbench();

		return frame !== undefined && await frame.evaluate(() => globalThis.__editor !== undefined).catch(() => false) ? frame : undefined;
	}, { "timeoutMs": 120_000, "intervalMs": 250, "sleep": (ms) => session.page.waitForTimeout(ms) });

	await workbench.evaluate(() => globalThis.__editor.ready);

	return workbench;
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

test("the demo's first typed hover", async () => {
	const workbench = await editor();
	// Type acquisition's runs while the hover waits, on the test's clock (the page's console has every hub record).
	const started = performance.now();
	const acquisitions = [];
	const onConsole = (message) => {
		const text = message.text();

		if (/^\[workbench\] [→←] ata /u.test(text)) {
			acquisitions.push(`${Math.round(performance.now() - started)}ms ${text.split(" {").slice(0, 2).join(" {")}`);
		}
	};

	session.page.on("console", onConsole);

	const { ms, states } = await workbench.evaluate(async () => {
		const api = globalThis.__editor.api;
		const uri = api.Uri.file("/workspace/src/App.tsx");
		const start = performance.now();
		const document = await api.workspace.openTextDocument(uri);
		// Each change of the hover's answer, with when it came: where a slow run's time went.
		const seen = [];

		await api.window.showTextDocument(document);

		const position = document.positionAt(document.getText().lastIndexOf("useState") + 1);

		while (performance.now() - start < 120_000) {
			const hovers = await api.commands.executeCommand("vscode.executeHoverProvider", uri, position);
			const text = (hovers ?? []).flatMap((hover) => hover.contents.map((content) => (typeof content === "string" ? content : content.value))).join(" ");
			const state = [["none", text === ""], ["loading", /loading/u.test(text)], ["typed", /useState[<(]/u.test(text)]].find(([, is]) => is)?.[0] ?? "other";

			if (seen.at(-1)?.[1] !== state) {
				seen.push([Math.round(performance.now() - start), state]);
			}

			// The syntax server answers first with a placeholder; the type is what's being timed.
			if (state === "typed") {
				return { "ms": performance.now() - start, "states": seen };
			}

			await new Promise((resolve) => {
				setTimeout(resolve, 100);
			});
		}

		return { "ms": Infinity, "states": seen };
	});

	session.page.off("console", onConsole);
	console.log(`typed hover: ${states.map(([at, state]) => `${state}@${at}ms`).join(" → ")}\n${acquisitions.map((line) => "  " + line).join("\n")}`);
	measured("typedHoverMs", ms);
});

test("memory by realm, at idle", async () => {
	const workbench = await editor();
	// The workbench's samples, from the metrics plane as debug-mcp keeps it (none until the tab has linked and answered).
	const samples = async () => {
		const [tab] = await debugMcp.tabs(2000).catch(() => []);

		return tab === undefined ? [] : debugMcp.metricsOf(tab.tab)?.read()["workbench"] ?? [];
	};
	const read = async () => (await samples()).filter((sample) => sample.values["memory.total"] !== undefined).at(-1)?.values;
	const before = (await read())?.["memory.total"];
	// What the gauge stands on, measured directly — so if no reading comes, the failure says why.
	const direct = await workbench.evaluate(async () => {
		const measure = performance.measureUserAgentSpecificMemory;
		const found = { "crossOriginIsolated": globalThis.crossOriginIsolated, "api": typeof measure };

		if (typeof measure === "function") {
			try {
				const result = await Promise.race([
					measure.call(performance),
					new Promise((_, reject) => {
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

		return latest !== undefined && latest["memory.total"] !== before ? latest : undefined;
	}, { "timeoutMs": 120_000, "intervalMs": 1000, "sleep": (ms) => session.page.waitForTimeout(ms) }).catch(async (error) => {
		const gauges = [...new Set((await samples()).flatMap((sample) => Object.keys(sample.values)))];

		throw new Error(error.message + " — measured directly: " + JSON.stringify(direct) + "; the workbench's gauges: " + (gauges.join(", ") || "none"));
	});

	// Every realm the reading has is recorded (the artifact shows them all); those with a budget are held to it.
	for (const [key, value] of Object.entries(values).filter(([key]) => key.startsWith("memory."))) {
		recorded("memoryMB." + key.slice("memory.".length), value);
	}

	for (const name of Object.keys(budgets).filter((budgeted) => budgeted.startsWith("memoryMB."))) {
		measured(name, results[name] ?? 0);
	}
});

// The script each realm loaded (the feature ledger's realm budgets: raising one is a line in this diff's budgets file).
test("script by realm, at idle", async () => {
	await editor();

	const bytes = new Map();
	// (what a realm's resource timing says its scripts were, decoded — a worker's own script is its creator's entry)
	const scripts = () => performance.getEntriesByType("resource").filter((entry) => entry.initiatorType === "script" || /\.m?js(?:[?#]|$)/u.test(entry.name)).reduce((total, entry) => total + (entry.decodedBodySize || 0), 0);
	const add = (realm, value) => {
		bytes.set(realm, (bytes.get(realm) ?? 0) + value);
	};

	for (const frame of session.page.frames()) {
		const url = frame.url();
		// (the shell, the workbench, the extension host's frame — not a preview's app or a webview: their code is theirs)
		const realm = frame === session.page.mainFrame() ? "shell" : /\/__vscode__\/host\.html/u.test(url) ? "workbench" : /webWorkerExtensionHostIframe/u.test(url) ? "extension host frame" : undefined;

		if (realm !== undefined) {
			add(realm, await frame.evaluate(scripts).catch(() => 0));
		}
	}

	// (a worker by its name, as the memory reading names realms: `ExtensionHostWorker -> TS semantic server #1` is the
	// TS semantic server's)
	for (const worker of session.page.workers()) {
		const name = await worker.evaluate(() => globalThis.name || "").catch(() => "");
		const realm = name === "ExtensionHostWorker" ? "extension host" : name.replace(/^ExtensionHostWorker -> /u, "").replace(/ #\d+$/u, "");

		add(realm === "" ? "worker" : realm, await worker.evaluate(scripts).catch(() => 0));
	}

	for (const [realm, value] of bytes) {
		recorded("scriptKB." + realm, value / 1024);
	}

	console.log("script by realm (KB):", JSON.stringify(Object.fromEntries([...bytes].map(([realm, value]) => [realm, Math.round(value / 1024)]))));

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
		const api = globalThis.__editor.api;
		const last = api.Uri.file(delivered.at(-1).path);
		const start = performance.now();

		globalThis.__architecture.hub.publish("project.openFiles", { "files": delivered, "openEditors": [] });

		while (performance.now() - start < 120_000) {
			try {
				await api.workspace.fs.stat(last);

				return performance.now() - start;
			} catch {
				await new Promise((resolve) => {
					setTimeout(resolve, 50);
				});
			}
		}

		return Infinity;
	}, files);

	measured("repoLoadMs", ms);
});

// What a test file's run costs the editor while it runs (workbench/run-cost.ts, the run's `cost`), as the commit's runs and
// runs_tests run one: in the debugger, beside a person typing. Its time, the page's long frames meanwhile and how much
// the tab grew, held to budgets. (The tab's growth after a run was first read as about 800 MB: that was the file's language
// services starting, and garbage. This suite's readings are eager, not waiting for a collection, so its growth is the
// run's garbage too, 176 MB here; the run keeps a few MB.)
test("a test file's run, and what it cost the editor", async () => {
	await editor();

	const file = "perf/cost.test.mjs";
	const cases = "for (let index = 0; index < 1000; index += 1) {\n\ttest(\"case \" + index, () => {\n\t\tconst values = Array.from({ \"length\": 2000 }, (_, at) => (at * 7919) % 2000);\n\n\t\tassert.equal(values.toSorted((one, other) => one - other)[index], index);\n\t});\n}\n";

	await session.request("files.write", { "path": file, "content": `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n${cases}` }, 30_000);

	// (a code file in the workspace starts what works on code — ESLint, cSpell, TypeScript's semantic server: about 500 MB,
	// measured 2026-11-29 — as a person's opening one does: not the run's, so a memory reading after they're up comes first)
	const latest = async () => {
		const [tab] = await debugMcp.tabs(2000).catch(() => []);

		return (tab === undefined ? [] : debugMcp.metricsOf(tab.tab)?.read()["workbench"] ?? []).filter((sample) => sample.values["memory.total"] !== undefined).at(-1);
	};

	await until("ESLint and cSpell up for the file", async () => (await latest())?.values["memory.eslint"] !== undefined && (await latest())?.values["memory.cspell"] !== undefined, { "timeoutMs": 240_000, "intervalMs": 1000, "sleep": (ms) => session.page.waitForTimeout(ms) });

	const settled = (await latest()).values["memory.total"];

	await until("a memory reading after they're up", async () => (await latest()).values["memory.total"] !== settled, { "timeoutMs": 240_000, "intervalMs": 1000, "sleep": (ms) => session.page.waitForTimeout(ms) });

	// (what its long frames were made of, by script and outside them — style, layout, paint — said, for where it differs:
	// 2026-11-29, none here and 14.8 s in CI's)
	const frames = { "workbench": session.workbench(), "page": session.page.mainFrame() };

	for (const frame of Object.values(frames)) {
		await frame.evaluate(() => {
			globalThis.__longFrames = [];
			new PerformanceObserver((list) => {
				globalThis.__longFrames.push(...list.getEntries().map((entry) => ({ "duration": entry.duration, "render": entry.renderStart > 0 ? entry.startTime + entry.duration - entry.renderStart : 0, "scripts": entry.scripts.map((script) => ({ "where": `${script.invokerType} ${script.invoker} @ ${script.sourceURL.replace(/^.*\/\/[^/]+/u, "").replace(/\?.*$/u, "")}:${script.sourceFunctionName}`, "duration": script.duration })) })));
			}).observe({ "type": "long-animation-frame" });
		});
	}

	let answer = await session.request("tests.run", { "files": [file] }, 120_000);

	while (answer.running !== undefined) {
		answer = await session.request("tests.run", { "run": answer.run }, 120_000);
	}

	for (const [name, frame] of Object.entries(frames)) {
		const entries = await frame.evaluate(() => globalThis.__longFrames ?? []);
		const scripts = Map.groupBy(entries.flatMap((entry) => entry.scripts), (script) => script.where);
		const total = (list) => Math.round(list.reduce((sum, each) => sum + each.duration, 0));

		console.log(`the run's long frames in the ${name}: ${String(entries.length)}, ${String(total(entries))} ms; in scripts ${String(total(entries.flatMap((entry) => entry.scripts)))} ms; rendering ${String(Math.round(entries.reduce((sum, entry) => sum + entry.render, 0)))} ms`);

		for (const [where, ran] of [...scripts].sort((one, other) => total(other[1]) - total(one[1])).slice(0, 8)) {
			console.log(`  ${String(total(ran))} ms ×${String(ran.length)} ${where.slice(0, 180)}`);
		}
	}

	assert.equal(answer.counts?.pass, 1000, `the run passed: ${JSON.stringify(answer.counts)}`);

	const ended = (await session.request("runs.list", undefined, 30_000)).find((each) => each.entry?.endsWith(file) && each.cost !== undefined);

	assert.ok(ended !== undefined, "the run has its cost");
	console.log("the run's time and long frames:", JSON.stringify(ended.cost));
	measured("runMs", ended.cost.ms);
	measured("runLongFramesMs", ended.cost.longFramesMs);

	// (its memory: the first reading after it ended, as a busy debug worker holds a reading until the run yields — every
	// 10 s here, and in CI a reading can take minutes, as the idle memory case's does)
	const run = await until("the run's memory, read after it ended", async () => (await session.request("runs.list", undefined, 30_000)).find((each) => each.entry?.endsWith(file) && each.cost?.afterMB !== undefined), { "timeoutMs": 240_000, "intervalMs": 1000, "sleep": (ms) => session.page.waitForTimeout(ms) });

	console.log("the run's cost:", JSON.stringify(run.cost));
	measured("runGrewMB", run.cost.grewMB ?? 0);
	recorded("runAfterMB", run.cost.afterMB);
});

/** Write the results, compare them with the last green run's, and — in CI — summarize them for the job. */
function report() {
	fs.writeFileSync(path.join(fs.tmpdir(), "performance.json"), JSON.stringify(results, null, "\t"));

	let baseline = {};

	try {
		baseline = JSON.parse(fs.readFileSync(process.env.PERF_BASELINE ?? ""));
	} catch { /* no baseline: the first run, or a local one */ }

	const rows = [];

	for (const [name, value] of Object.entries(results)) {
		const { max, warnAbove } = budgets[name] ?? {};
		const before = baseline[name];
		const change = typeof before === "number" && before > 0 ? (value - before) / before : undefined;

		if (change !== undefined && warnAbove !== undefined && change > warnAbove) {
			// A GitHub annotation, from any step's output.
			console.log(`::warning title=Performance::${name} rose ${Math.round(change * 100)}% since the last green run (${before} → ${value})`);
		}

		rows.push(`| ${name} | ${value} | ${before ?? "—"} | ${change === undefined ? "—" : (change >= 0 ? "+" : "") + Math.round(change * 100) + "%"} | ${max ?? "—"} |`);
	}

	if (process.env.GITHUB_STEP_SUMMARY !== undefined) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### Performance", "", "| | now | last green | change | budget |", "|---|---|---|---|---|", ...rows, ""].join("\n"));
	}

	console.log(["performance:", ...rows].join("\n"));
}
