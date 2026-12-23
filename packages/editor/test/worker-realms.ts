/**
 * Every module the editor loads into a realm of its own loads there: started as its starter starts it (a worker importing
 * it, or a classic worker's script, as a web extension starts one), on the editor's origin, with only the globals its
 * realm has — a worker's. One that reads a global its realm lacks as it loads (util's env reads `process`) fails here, by
 * name, with where it threw — not as a run that never starts and a test that times out.
 *
 * Which chunk lands in which realm is the bundler's choice: a module shared by two entries becomes a chunk of its own,
 * loaded before either entry's own code (and before a shim at its top). This is what checks the outcome.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/worker-realms.ts
 */
import assert from "node:assert/strict";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";

import { URL_UNDER_TEST } from "./architecture-harness";

/** What's built that runs in a realm of its own, by its path in dist/: the module workers the workbench starts (BABLR's, ESLint's,
 *  Run File's, Run Spec's and the packages' reader: `new Worker(new URL("./worker.ts", import.meta.url))`, built to assets/worker-<hash>.js, or
 *  to assets/<folder>-worker.js while the dev server watches its build), found from the workbench's entry and what it imports, since dist/ keeps an earlier build's beside this one's; the classic
 *  workers an extension starts beside its bundle (extensions/<name>/<file>.js, not its bundle `extension-<hash>.js`); and
 *  the engines a TypeScript server plugin loads, beside it in its extension's folder (extensions/<name>/node_modules/
 *  <plugin>/). The plugins themselves aren't: tsserver loads them into its own worker. */
const DIST = path.join(import.meta.dirname, "../dist");
const WORKERS = (() => {
	const seen = new Set<string>();
	const found = new Set<string>();
	const visit = (file) => {
		if (seen.has(file) || !fs.existsSync(path.join(DIST, file))) {
			return;
		}

		seen.add(file);

		const code = fs.readFileSync(path.join(DIST, file));

		for (const [, worker] of code.matchAll(/new URL\(["`](assets\/[\w-]*worker[\w-]*\.js)["`],\s*import\.meta\.url\)/gu)) {
			found.add(worker);
		}

		for (const [, imported] of code.matchAll(/(?:from\s*|import\()["`]\.\/([\w./-]+\.js)["`]/gu)) {
			visit(path.posix.join(path.posix.dirname(file), imported));
		}
	};

	visit("workbench.js");

	return [...found];
})();
const EXTENSIONS = fs.readdirSync(path.join(DIST, "extensions")).flatMap((name) => {
	const folder = path.join(DIST, "extensions", name);
	const modules = path.join(folder, "node_modules");
	const classic = fs.readdirSync(folder).filter((file) => file.endsWith(".js") && !file.startsWith("extension-")).map((file) => `extensions/${name}/${file}`);
	const engines = fs.existsSync(modules)
		? fs.readdirSync(modules).flatMap((plugin) => fs.readdirSync(path.join(modules, plugin)).filter((file) => file.endsWith(".js") && file !== "index.js").map((file) => `extensions/${name}/node_modules/${plugin}/${file}`))
		: [];

	return [
		...classic,
		...engines
	];
});
/** What TypeScript's server reads files through, imported into its worker (type-server/index.ts). */
const TYPE_SERVER = "type-server.js";
const ENTRIES = [
	TYPE_SERVER,
	...WORKERS,
	...EXTENSIONS
].sort((one, other) => one.localeCompare(other));
/** A classic worker's script, which a web extension starts by its URL; the rest are modules. */
const isClassic = (entry) => /^extensions\/[\w-]+\/[\w-]+\.js$/u.test(entry);
/** What a workbench worker was built from, as its statements are counted under it (build/coverage.ts): `bablr/worker.ts`. */
const sourceOf = (entry) => /"packages\/editor\/([\w/-]+\/worker\.ts)"/u.exec(fs.readFileSync(path.join(DIST, entry)))?.[1];

/** How long one may take to load (Run File's worker's tsval is megabytes). */
const LOAD_MS = 60_000;

let browser;
let page;

before(async () => {
	browser = await launchChromium({});
	page = await browser.newPage();
	// WORKAROUND: tsx keeps a function's name by wrapping it in __name, which a function sent to the page by its text calls.
	await page.addInitScript("globalThis.__name = (target) => target;");
	// (any page of the editor's origin: its headers make it cross-origin isolated, as the editor is)
	await page.goto(new URL("__vscode__/extensions/history/package.json", URL_UNDER_TEST).href);
});

after(async () => {
	await browser?.close();
});

test("the entries are found", () => {
	const sources = WORKERS.map(sourceOf);
	const said = "the workbench starts BABLR's, ESLint's, Run File's, Run Spec's and the packages' reader's workers: " + WORKERS.join(", ");

	assert.equal(WORKERS.length, 5, said);

	// (a worker is named only where its statements are counted, which CI's build isn't unless dispatched)
	if (sources.every((source) => source !== undefined)) {
		assert.deepEqual(sources.toSorted(), [
			"bablr/worker.ts",
			"eslint/worker.ts",
			"npm/disk/worker.ts",
			"run/worker.ts",
			"spec/worker.ts"
		], said);
	}

	assert.ok(ENTRIES.includes("extensions/capabilities/packages.js"), "the dependency baseline's worker is beside its extension: " + EXTENSIONS.join(", "));
	assert.ok(ENTRIES.includes("extensions/history/node_modules/history-ts-plugin/history-engine.js"), "the tsserver plugin's engine is beside it: " + EXTENSIONS.join(", "));
});

/** Load `entry` as its starter does, in its realm: undefined when it loaded, else why it couldn't. */
async function load(entry) {
	const url = new URL("__vscode__/" + entry, URL_UNDER_TEST).href;
	const outcome = await page.evaluate(({ url, classic, timeoutMs }) => new Promise((resolve) => {
		const boot = classic
			? `try { importScripts(${JSON.stringify(url)}); postMessage({ "loaded": true }); } catch (error) { postMessage({ "failed": String(error && error.stack || error) }); }`
			: `try { await import(${JSON.stringify(url)}); postMessage({ "loaded": true }); } catch (error) { postMessage({ "failed": String(error && error.stack || error) }); }`;
		const worker = new Worker(URL.createObjectURL(new Blob([boot], { "type": "text/javascript" })), classic
			? {}
			: { "type": "module" });
		const done = (result) => {
			worker.terminate();
			resolve(result);
		};

		worker.addEventListener("message", (event) => {
			if (event.data?.loaded === true || typeof event.data?.failed === "string") {
				done(event.data);
			}
		});
		worker.addEventListener("error", (event) => {
			event.preventDefault();
			done({ "failed": `${event.message} (${event.filename}:${event.lineno})` });
		});
		setTimeout(() => {
			done({ "failed": `didn't finish loading in ${timeoutMs / 1000} s` });
		}, timeoutMs);
	}), {
		"url": url,
		"classic": isClassic(entry),
		"timeoutMs": LOAD_MS
	});

	return outcome.failed;
}

for (const entry of ENTRIES) {
	const source = WORKERS.includes(entry)
		? sourceOf(entry)
		: undefined;

	test(`${entry}${source === undefined
		? ""
		: ` (${source})`} loads in a worker of its own`, async () => {
		const failed = await load(entry);

		assert.equal(failed, undefined, `${entry} couldn't load: ${failed}`);
	});
}
