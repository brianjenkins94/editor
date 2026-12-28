import type { Hub } from "@brianjenkins94/hub";
import type { ArchitectureStore, Gauge, MemoryMeasurement } from "@brianjenkins94/observability";
import { serve } from "@brianjenkins94/hub";
import { longFrameGauge, memoryGauge, reportMetrics, spanMetrics } from "@brianjenkins94/observability";
import { isEntry } from "@brianjenkins94/util/env";
import { fsGauge } from "./fs-boundaries";

const SUPERBLOCK_MAGIC = 0x62732E7A;

const withoutFragment = (url: string): string => url.split("#")[0];

function workerName(id: string, label: string | undefined): string {
	if (id.startsWith("exthost:LocalWebWorker")) {
		return "extension host";
	}

	return (label ?? id.replace(/^(?:nested:|worker:|ext:[^/]+\/)/u, "")).replace(/\s+#\d+$/u, "").replace(/\.js$/u, "");
}

function workerNames(store: ArchitectureStore): Map<string, string> {
	const names = new Map<string, string>();

	for (const [id, node] of store.nodes) {
		const url = node.spec.meta?.["url"];

		if (typeof url === "string") {
			// (one of the workbench's own by the name it's started with, as its file's has a hash in a build)
			names.set(withoutFragment(url), workerName(id, node.spec.label ?? (id.startsWith("worker:")
				? node.spec.detail
				: undefined)));
		}
	}

	return names;
}

function realmName(url: string, scope: string, workers = new Map<string, string>()): string {
	const known = workers.get(withoutFragment(url));
	let path: string;

	if (known !== undefined) {
		return known;
	}

	try {
		path = new URL(url).pathname;
	} catch {
		return scope === ""
			? "shared"
			: "unnamed workers";
	}

	if (url.startsWith("blob:")) {
		return "unnamed workers";
	}

	const named: [RegExp, string][] = [
		[/\/__vscode__\/host\.html$/u, "workbench"],
		[/\/lsp\/node-worker\.js$/u, "node"],
		[/\/lsp\/debug-worker\.js$/u, "debug-worker"],
		[/webWorkerExtensionHostIframe/u, "exthost-iframe"]
	];

	for (const [pattern, name] of named) {
		if (pattern.test(path)) {
			return name;
		}
	}

	const preview = /\/__virtual__\/(?:[^/]+\/)?(\d+)\//u.exec(path);

	if (preview !== null) {
		return "preview:" + preview[1];
	}

	return scope === "Window"
		? "page"
		: path.split("/").pop() || "unnamed workers";
}

function workspaceFill(buffer: ArrayBufferLike): Record<string, number> | undefined {
	const view = new DataView(buffer);

	if (buffer.byteLength < 256 || view.getUint32(4, true) !== SUPERBLOCK_MAGIC || view.getUint16(8, true) !== 2) {
		return undefined;
	}

	const total = (buffer as SharedArrayBuffer).maxByteLength;
	const state = view.getUint32(48, true);
	let free: number;

	for (;;) {
		const generation = view.getBigUint64(state + 8, true);
		const commit = state + 24 + Number(generation & 1n) * 60;

		free = view.getUint32(commit + 32, true) + view.getUint32(commit + 44, true) * view.getUint32(20, true) + view.getUint32(commit + 56, true);

		if (view.getBigUint64(state + 8, true) === generation) {
			break;
		}
	}

	const used = total - free;

	return {
		"usedMB": used / 1048576,
		"totalMB": total / 1048576,
		"percent": total > 0
			? (used / total) * 100
			: 0
	};
}

function refreshed(read: () => Promise<number | undefined>, everyMs: number): Gauge {
	let latest: number | undefined;
	const refresh = (): void => {
		read().then((value) => {
			latest = value;
		}, () => undefined).finally(() => {
			setTimeout(refresh, everyMs);
		});
	};

	refresh();

	return () => latest;
}

// Memory by realm, with each shared buffer counted once: Chrome counts one whole in every realm that has it, used or not,
// and in the total each time. The workbench's, its workspace and the runs' stores, are `workbench buffers`, and what a
// realm is left with is its own (F-75). A realm that turns out not to have them, as it's under their size, is as it was.
function countedOnce(latest: Record<string, number>, buffersMB: number, sharedMB: Record<string, number>): Record<string, number> {
	const counted = { ...latest, "workbench": latest["workbench"] - buffersMB, "workbench buffers": buffersMB };

	for (const [realm, each] of Object.entries(sharedMB)) {
		if (counted[realm] >= each) {
			counted[realm] -= each;
			counted["total"] -= each;
		}
	}

	return counted;
}

// Which realms have the workspace's buffer, and the runs' stores too: what each is started with.
const HAVE_WORKSPACE = ["TS semantic server", "TS syntax server", "eslint"];
const HAVE_STORES = ["eslint"];

export function reportWorkbenchMetrics(hub: Hub, workspaceBuffer: SharedArrayBuffer | undefined, store?: ArchitectureStore, buffers: () => SharedArrayBuffer[] = () => [], documents?: Gauge): () => void {
	const metrics = reportMetrics(hub);
	let handled = 0;
	let since = performance.now();
	const untap = hub.tap((event) => {
		if (event.type === "publish" || (event.type === "receive" && "subject" in event.frame)) {
			handled += 1;
		}
	});

	let realms: { "at": number; "realms": RealmMemory[] } | undefined;
	let workspaceMB = 0;
	let storesMB = 0;

	const memory = memoryGauge({
		"everyMs": 10000,
		"name": (url, scope) => realmName(url, scope, store === undefined
			? undefined
			: workerNames(store)),
		"measured": (measurement) => {
			workspaceMB = (workspaceBuffer?.byteLength ?? 0) / 1048576;
			storesMB = buffers().reduce((sum, buffer) => sum + buffer.byteLength, 0) / 1048576;
			realms = {
				"at": Date.now(),
				"realms": realmsOf(measurement)
			};
		}
	});

	metrics.gauge("memory", () => {
		const latest = memory() as Record<string, number> | undefined;

		return latest?.["workbench"] === undefined
			? latest
			: countedOnce(latest, workspaceMB + storesMB, Object.fromEntries(HAVE_WORKSPACE.map((realm) => [realm, workspaceMB + (HAVE_STORES.includes(realm)
					? storesMB
					: 0)])));
	});

	const unserve = serve(hub, "devtools.realms", () => realms ?? thisWindow() ?? null);

	metrics.gauge("hub", () => {
		const now = performance.now();
		const perSecond = now > since
			? (handled * 1000) / (now - since)
			: 0;

		handled = 0;
		since = now;

		return perSecond;
	});
	metrics.gauge("storage", refreshed(async () => ((await navigator.storage.estimate()).usage ?? 0) / 1048576, 15000));

	if (workspaceBuffer !== undefined) {
		metrics.gauge("workspace", () => workspaceFill(workspaceBuffer));
	}

	metrics.gauge("fs", fsGauge);
	if (documents !== undefined) {
		metrics.gauge("documents", documents);
	}

	return () => {
		untap();
		unserve();
		metrics.dispose();
	};
}

export interface RealmMemory { "url": string; "scope": string; "bytes": number }

function thisWindow(): { "at": number; "realms": RealmMemory[] } | undefined {
	const { memory } = performance as Performance & { "memory"?: { "usedJSHeapSize": number } };

	return memory === undefined
		? undefined
		: {
				"at": Date.now(),
				"realms": [
					{ "url": location.href, "scope": "Window", "bytes": memory.usedJSHeapSize }
				]
			};
}

function realmsOf(measurement: MemoryMeasurement): RealmMemory[] {
	const byRealm = new Map<string, RealmMemory>();

	for (const { bytes, attribution } of measurement.breakdown) {
		const [only] = attribution;

		if (attribution.length !== 1 || only?.url === undefined || only.scope === undefined) {
			continue;
		}

		const key = only.scope + " " + only.url;
		const known = byRealm.get(key) ?? { "url": only.url, "scope": only.scope, "bytes": 0 };

		known.bytes += bytes;
		byRealm.set(key, known);
	}

	return [
		...byRealm.values()
	];
}

export function reportSpanMetrics(hub: Hub): { "record": (record: unknown) => void; "dispose": () => void } {
	const metrics = reportMetrics(hub);
	const spans = spanMetrics();

	metrics.gauge("spans", spans.gauge);

	return {
		"record": spans.record,
		"dispose": () => {
			metrics.dispose();
		}
	};
}

export function reportShellMetrics(hub: Hub): () => void {
	const metrics = reportMetrics(hub);

	metrics.gauge("longFrames", longFrameGauge(window));

	return () => {
		metrics.dispose();
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const SITE = "http://localhost:5173";

	// a realm's name from its URL: the workbench, the debug worker, the extension host's frame, the page
	assert.equal(realmName(`${SITE}/__vscode__/host.html?pane=a`, "Window"), "workbench");
	assert.equal(realmName(`${SITE}/__vscode__/lsp/debug-worker.js`, "DedicatedWorkerGlobalScope"), "debug-worker");
	assert.equal(realmName(`${SITE}/__vscode__/webWorkerExtensionHostIframe.html`, "Window"), "exthost-iframe");
	assert.equal(realmName(`${SITE}/someone/repo`, "Window"), "page", "the shell and the app frame share the page's");
	assert.equal(realmName(`${SITE}/__vscode__/assets/something.worker.js`, "DedicatedWorkerGlobalScope"), "something.worker.js");

	// a buffer three realms have is counted once, in the workbench's line and the total; one said to have it and too small to, as before
	assert.deepEqual(countedOnce({ "total": 1700, "workbench": 600, "TS semantic server": 550, "eslint": 520, "TS syntax server": 30 }, 500, { "TS semantic server": 500, "eslint": 500, "TS syntax server": 500 }), {
		"total": 700,
		"workbench": 100,
		"workbench buffers": 500,
		"TS semantic server": 50,
		"eslint": 20,
		"TS syntax server": 30
	});

	// a memory measurement, by realm: each window's and worker's bytes, a realm measured in parts added up, what's shared left out (realmsOf, for the run's DevTools endpoint)
	{
		const measurement = {
			"bytes": 60,
			"breakdown": [
				{
					"bytes": 30,
					"attribution": [
						{ "url": "http://localhost:5173/__vscode__/host.html", "scope": "Window" }
					]
				},
				{
					"bytes": 5,
					"attribution": [
						{ "url": "http://localhost:5173/__vscode__/host.html", "scope": "Window" }
					]
				},
				{
					"bytes": 20,
					"attribution": [
						{ "url": "http://localhost:5173/debug-worker.js", "scope": "DedicatedWorkerGlobalScope" }
					]
				},
				{ "bytes": 5, "attribution": [] }
			]
		};

		assert.deepEqual(realmsOf(measurement), [
			{ "url": "http://localhost:5173/__vscode__/host.html", "scope": "Window", "bytes": 35 },
			{ "url": "http://localhost:5173/debug-worker.js", "scope": "DedicatedWorkerGlobalScope", "bytes": 20 }
		]);
	}

	// each worker the architecture store knows, by its URL, named as the store names it: the extension host, a label, an id's own name
	{
		const node = (label, url) => ({
			"spec": {
				...label === undefined
					? {}
					: { "label": label },
				"meta": url === undefined
					? {}
					: { "url": url }
			}
		});
		const store = {
			"nodes": new Map([
				[
					"exthost:LocalWebWorker:1",
					node("whatever", `${SITE}/ext-host.js#1`)
				],
				[
					"worker:debug-worker.js #2",
					node(undefined, `${SITE}/__vscode__/lsp/debug-worker.js`)
				],
				[
					"worker:worker-Dx1.js",
					{
						"spec": { "detail": "eslint", "meta": { "url": `${SITE}/__vscode__/assets/worker-Dx1.js` } }
					}
				],
				[
					"nested:packages-worker.js",
					node(undefined, `${SITE}/__vscode__/lsp/packages-worker.js`)
				],
				[
					"ext:eslint/eslint-server",
					node("eslint server #3", `${SITE}/__vscode__/eslint.js`)
				],
				[
					"shell",
					node("shell", undefined)
				]
			])
		} as unknown as ArchitectureStore;

		assert.deepEqual(Object.fromEntries(workerNames(store)), {
			[`${SITE}/ext-host.js`]: "extension host",
			[`${SITE}/__vscode__/lsp/debug-worker.js`]: "debug-worker",
			[`${SITE}/__vscode__/assets/worker-Dx1.js`]: "eslint",
			[`${SITE}/__vscode__/lsp/packages-worker.js`]: "packages-worker",
			[`${SITE}/__vscode__/eslint.js`]: "eslint server"
		});
		assert.equal(realmName(`${SITE}/__vscode__/lsp/packages-worker.js`, "DedicatedWorkerGlobalScope", workerNames(store)), "packages-worker", "and the memory gauge names a realm by it");
	}
}
