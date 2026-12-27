/**
 * The tests that run in the editor (test/in-editor/): each spec written into a real editor's workspace, opened, and run
 * by Run File (`run.file`, run/index.ts), where it drives an editor of its own in a preview window, as a person uses it. This only starts them and says how they went: what they test is theirs. They run in
 * batches, each in a session (a browser) of its own: every spec's
 * editor is a frame of the one page, so they share its renderer, which keeps what they used, freed or not (measured
 * 2026-11-10: about 60 MB a spec that never came back, the live JavaScript 0.8 GB at the end of a run that held 6.2), and
 * near 9 GB it crashes.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/in-editor.ts
 */
import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";

import { startSession } from "./architecture-harness";

const FOLDER = new URL("in-editor/", import.meta.url);
/** IN_EDITOR_SHARD=<i>/<n>: every n-th spec from the i-th, for CI's shards, each on a runner of its own — one at a time,
 *  all of them took 32 min there on 2026-11-19 (96bb5b36), past the job's limit. */
const [SHARD, SHARDS] = (process.env["IN_EDITOR_SHARD"] || "1/1").split("/").map(Number);
/** One of the agent tools' suites, run in the editor as a person changing the editor there runs it: it holds the session they
 *  have there (in-editor/session.ts). The rest run on a machine, where each has a browser of its own. */
const SUITE = "../agent-tools/vscode-trace.ts";
/** IN_EDITOR_ONLY=<part of a name>[,<another>]: only the specs they name, while writing one, or one after another to see
 *  what one leaves the next (IN_EDITOR_SESSIONS=1). */
const SPECS = [...fs.readdirSync(FOLDER).filter((file) => file.endsWith(".spec.ts")), SUITE].filter((file) => (process.env["IN_EDITOR_ONLY"] ?? "").split(",").some((part) => file.includes(part))).filter((_, index) => index % SHARDS === SHARD - 1);

/** What a spec serves from its workspace as the repository has it: for admin.spec the admin app and the configs
 *  its architecture page is drawn from, each with the packages it's linked to (linkedFrom). There only while that spec runs: the editor parses and lints what its
 *  workspace holds, and fetches its packages, in the renderer every spec shares (with these 101 files there, architecture.spec
 *  took 69 and 78 s; without, 18 and 20: 2026-12-15). */
const SERVED = {
	"admin.spec.ts": [
		"packages/admin",
		"packages/api/wrangler.jsonc",
		"packages/site"
	]
};
const REPOSITORY = new URL("../../../", import.meta.url);

/** `folder`, and every folder its package is linked to (`file:`), and theirs. */
function linkedFrom(folder, found = new Set()) {
	const manifest = new URL(`${folder}/package.json`, REPOSITORY);

	if (!found.has(folder)) {
		found.add(folder);

		if (fs.existsSync(manifest)) {
			for (const link of Object.values<string>(JSON.parse(fs.readFileSync(manifest))["dependencies"] ?? {}).filter((each) => each.startsWith("file:"))) {
				linkedFrom(path.posix.join(folder, link.slice("file:".length)), found);
			}
		}
	}

	return [...found] as string[];
}

/** What `spec` serves, by folder or file. */
const servedTo = (spec) => [...new Set<string>(SERVED[spec].flatMap((folder) => linkedFrom(folder)))];

/** A session with every spec written into its workspace. */
async function sessionWithSpecs() {
	const session = await startSession();

	for (const file of [...fs.readdirSync(FOLDER), SUITE, "../architecture-harness.ts"]) {
		await session.request("files.write", {
			"path": path.posix.join("in-editor", file),
			"content": fs.readFileSync(new URL(file, FOLDER))
		}, 30_000);
	}

	// (what the suite's harness imports, by the manifest a run finds its packages in)
	const { dependencies } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));

	await session.request("files.write", {
		"path": "package.json",
		"content": JSON.stringify({
			"dependencies": { "@brianjenkins94/util": dependencies["@brianjenkins94/util"] }
		})
	}, 30_000);

	return session;
}

/** How long a spec may run: the slowest that passes takes under 30 s (2026-11-17), and a stall once ran 2 h 40 min (the
 *  page crashed: 2026-11-17, playwright-in-editor.spec). */
const SPEC_MS = Number(process.env["IN_EDITOR_SPEC_MS"] ?? 300_000);

/** How many sessions run at once, each its own browser (and so its own renderer, where ~9 GB is the limit: two specs at once in
 *  one crashed it, 2026-11-18), taking specs from one queue. Two here (all 43 in 170 s against 306, ~10 GB of renderers
 *  between them); one on CI, whose runner has less to spare. */
const SESSIONS = Number(process.env["IN_EDITOR_SESSIONS"] ?? (process.env["CI"] === undefined
	? 2
	: 1));

/** What `spec` serves, written into `session`'s workspace. */
async function serve(session, spec) {
	const served = execFileSync("git", ["ls-files", ...servedTo(spec)], { "cwd": REPOSITORY, "encoding": "utf8" }).split("\n").filter((file) => /\.(?:css|html|js|json|jsonc|ts|tsx)$|_redirects$/u.test(file));

	for (const file of served) {
		await session.request("files.write", {
			"path": file,
			"content": fs.readFileSync(new URL(file, REPOSITORY))
		}, 30_000);
	}
}

/** A spec's run, with what it serves there only meanwhile. */
async function ranServed(session, spec) {
	if (SERVED[spec] === undefined) {
		return ran(session, spec);
	}

	await serve(session, spec);

	try {
		return await ran(session, spec);
	} finally {
		for (const path of servedTo(spec)) {
			await session.request("files.delete", { "path": path }, 30_000).catch(() => undefined);
		}
	}
}

/** A spec, run to its end by Run File in `session`'s editor; one still going at SPEC_MS, or stopped to ask, is stopped, rather
 *  than holding every spec after it. */
async function ran(session, spec) {
	const started = Date.now();
	const file = path.posix.join("in-editor", spec);
	const answer = await session.request("run.file", { "path": file, "timeoutMs": SPEC_MS }, SPEC_MS + 30_000);

	await within(collect(session).catch(() => undefined), 15_000);

	// (with sessions at once, which one: the specs before it there are the ones it may meet)
	console.log(`${SESSIONS > 1
		? `[session ${String(session.lane)}] `
		: ""}${spec}: ${String(Date.now() - started)} ms${await heapOf(session)}`);

	if (answer.exit !== 0) {
		console.log(`[in-editor] ${spec} said:\n  ${answer.output.join("\n  ")}`);
	}

	if (answer.exit === undefined) {
		for (const run of (await session.request("runs.list", {})).filter((each) => each.title === `Run File ${file}` && each.state === "running")) {
			await session.request("runs.stop", { "id": run.id });
		}

		return {
			"tests": [],
			"error": answer.asking === undefined
				? `still running after ${String(SPEC_MS / 1000)} s`
				: `it asked for ${JSON.stringify(answer.asking)}`
		};
	}

	return {
		"tests": answer.tests ?? [],
		...answer.exit === 0
			? {}
			: { "error": `it exited ${String(answer.exit)}: ${answer.output.slice(-20).join("\n")}` }
	};
}

/** IN_EDITOR_HEAP=1: the renderer's JS heap as each spec ends (every editor on the page shares it) — what a spec leaves an
 *  editor that's shared, and whether a reset gives it back. */
const HEAP = process.env["IN_EDITOR_HEAP"] === "1";
const cdp = new WeakMap();

/** The page's garbage collected: a closed editor's file stores, some 600 MB, are held until it is, and the browser is in no
 *  hurry, as what holds them is small (five editors' were held as reload.spec ended, 2026-12-26: F-219). */
async function collect(session) {
	if (!cdp.has(session)) {
		const client = await session.page.context().newCDPSession(session.page);

		await client.send("Performance.enable");
		cdp.set(session, client);
	}

	await cdp.get(session).send("HeapProfiler.collectGarbage");
}

async function heapOf(session) {
	if (!HEAP) {
		return "";
	}

	const { metrics } = await cdp.get(session).send("Performance.getMetrics");
	const used = metrics.find(({ name }) => name === "JSHeapUsedSize")?.value ?? 0;
	// (the renderers as the system has them: their workers' heaps and buffers too, which the page's own heap doesn't count)
	const renderers = execSync("ps -A -o rss=,command=", { "encoding": "utf8" }).split("\n").filter((line) => line.includes("--type=renderer") && line.includes("ms-playwright")).map((line) => Number(line.trim().split(/\s+/u)[0]) * 1024);

	return `, heap ${String(Math.round(used / 1024 / 1024))} MB, renderers ${renderers.map((bytes) => String(Math.round(bytes / 1024 / 1024))).join("+")} MB`;
}

/** `work`, or undefined once `ms` pass: what's asked of a page that may have crashed (a frame's evaluate waits for ever). */
async function within(work, ms) {
	let timer;

	return Promise.race([
		work,
		new Promise((resolve) => { timer = setTimeout(resolve, ms); })
	]).finally(() => { clearTimeout(timer); });
}

/** What a failed spec's editors are asked for (sayWhatHappened). */
const ON_SCREEN = ".tab, .notification-list-item, .monaco-dialog-box, .statusbar-item.left, .quick-input-widget:not([style*='display: none']), .markers-panel .monaco-list-row, .viewpane-filter input";

/** What's on screen in each frame still open, and what the page printed: why a spec failed on a runner nobody can watch.
 *  And how it looked, as `architecture-spec-<time>.png` in the temp folder (CI uploads its `architecture-*` files when a
 *  run fails): a click refused for what's on top of its element is a layout's, which no text says. */
async function sayWhatHappened(session) {
	const shot = `${os.tmpdir()}/architecture-spec-${String(Date.now())}.png`;

	if (await session.page.screenshot({ "path": shot }).then(() => true, () => false)) {
		console.log(`[in-editor] how it looked: ${shot}`);
	}

	for (const frame of session.page.frames()) {
		// (Problems' rows and a filter box's text too: what a list showed, and what it was filtered by — in every editor, a
		// file open in it or not: log.spec's had none when it failed on CI, 1bbba327, and wasn't said)
		const shown = await frame.evaluate((selectors) => {
			if (document.querySelector(".monaco-workbench") === null) {
				return [];
			}

			const said = (element) => element.value ?? (element.getAttribute("aria-label") || element.textContent);

			return Array.from(document.querySelectorAll(selectors), (element) => `${element.className}: ${said(element).slice(0, 200)}`).filter((line) => !line.endsWith(": "));
		}, ON_SCREEN).catch(() => []);

		if (shown.length > 0) {
			console.log(`[in-editor] on screen in ${frame.url().slice(0, 100)}:\n  ${shown.join("\n  ")}`);
		}
	}

	console.log(`[in-editor] printed:\n  ${session.printed().filter((line) => !/^\{"context|^%c|^console\.group|^\s*$|^[←→]|observability\.|node_modules|ata\.|\.cdn/u.test(line)).slice(-120).map((line) => line.slice(0, 220)).join("\n  ")}`);
}

/** The windows a failed spec's tests left open (test windows: no server's), closed by their Close once what they showed is
 *  said: each holds a whole editor, and three left open crashed a session's renderer (2026-11-18). Only one spec at a time,
 *  when every test window open is the failed spec's. */
async function closeLeftOpen(session) {
	const close = session.page.locator("app-window[data-preview-port='0']").locator(".app-window-controls [title='Close'], .app-window-controls [aria-label='Close']");

	for (let left = await close.count(); left > 0; left -= 1) {
		await close.first().click({ "timeout": 5000 }).catch(() => undefined);
	}
}

/** How many specs run at once: each has an editor of its own in a window of its own, all in one renderer process (they're
 *  the page's same-origin frames). One since 2026-11-18: two at once (since 2026-11-09, when three crashed near 9 GB) held
 *  two editors live in that renderer, 5.6–7.3 GB between specs, and a session of twelve crashed near 9 in 3 runs of 5; and
 *  beside each other some specs took ten times as long (commit-beside, dependency-baseline). One at a time, all 43 ran in
 *  one session, peaking at 5.1 GB, in 351 s against 266. */
const AT_ONCE = Number(process.env["IN_EDITOR_AT_ONCE"] ?? 1);
/** How many specs a session runs before the next one starts afresh (a browser's start and the outer editor's boot each
 *  time): all of them, one at a time leaving the renderer nothing that grows. Eight, two at once. */
const BATCH = Number(process.env["IN_EDITOR_BATCH"] ?? (SPECS.length || 1));
/** COVERAGE=1 reads each test's counts around it (architecture-harness.ts), so a spec is run in its test, one at a time, each
 *  with the page to itself, in one session. */
const COUNTING = process.env["COVERAGE"] === "1";
/** COVERAGE=1's one session, once it's started. */
const counting = { "session": undefined };
let answers;

/** Whether a spec's run failed (or ran nothing). */
const failed = (file) => file.tests.length === 0 || file.tests.some(({ outcome }) => outcome !== "pass");

/** Every spec's run, started once, a batch to a session and `AT_ONCE` at a time: each test here awaits its own. A
 *  failure says what was on screen while its session is open. */
function runs() {
	if (answers === undefined) {
		const settled = new Map(SPECS.map((spec) => {
			let finish;
			const promise = new Promise((resolve) => { finish = resolve; });

			return [
				spec,
				{ "promise": promise, "finish": finish }
			];
		}));
		const started = Date.now();

		answers = settled;
		// (one queue: each session takes the next spec as it's free, so a slow spec holds only its own)
		const queue = [...SPECS];

		void (async () => {
			await Promise.all(Array.from({ "length": SESSIONS }, async (_, lane) => {
				while (queue.length > 0) {
					let session;
					let taken = 0;

					try {
						session = await sessionWithSpecs();
						session.lane = lane + 1;
						await Promise.all(Array.from({ "length": AT_ONCE }, async () => {
							while (queue.length > 0 && taken < BATCH) {
								const spec = queue.shift();

								taken += 1;

								const file = await ranServed(session, spec).catch((error: unknown) => ({
									"tests": [],
									"error": String(error)
								}));

								if (failed(file)) {
									await within(sayWhatHappened(session).catch(() => undefined), 15_000);

									if (AT_ONCE === 1) {
										await within(closeLeftOpen(session).catch(() => undefined), 30_000);
									}
								}

								settled.get(spec).finish(file);
							}
						}));
					} catch (error) {
						// (a session that didn't start: the batch it would have run says so)
						for (const spec of queue.splice(0, BATCH - taken)) {
							settled.get(spec).finish({ "tests": [], "error": `its session didn't start: ${String(error)}` });
						}
					} finally {
						await within(session?.close("in-editor").catch(() => undefined), 30_000);
					}
				}
			}));

			console.log(`all specs, ${String(SESSIONS)} sessions, ${String(AT_ONCE)} at once in each, ${String(BATCH)} a session: ${String(Date.now() - started)} ms`);
		})();
	}

	return answers;
}

before(async () => {
	if (COUNTING) {
		counting.session = await sessionWithSpecs();
	}
});

after(async () => {
	await counting.session?.close("in-editor");
});

async function closeWindows(session) {
	await session.page.evaluate(() => {
		for (const element of document.querySelectorAll("app-window[data-preview-port]")) {
			element.remove();
		}
	});
}

for (const spec of SPECS) {
	test(spec, async () => {
		// (the windows the spec before left, its counts read)
		if (COUNTING) {
			await closeWindows(counting.session);
		}

		const file = COUNTING
			? await ranServed(counting.session, spec)
			: await runs().get(spec).promise;

		if (COUNTING && failed(file)) {
			await sayWhatHappened(counting.session);
		}

		assert.deepEqual(file.tests.filter(({ outcome }) => outcome !== "pass").map(({ id }) => id), [], file.error);
		assert.ok(file.tests.length > 0, file.error ?? "it ran something");
	});
}
