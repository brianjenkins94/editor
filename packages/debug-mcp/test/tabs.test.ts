import * as assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "@brianjenkins94/util/until";

import { standInTabs } from "./stand-in-tabs";

// Two tabs whose hubs have the same ids (every editor tab has a `root`): debug-mcp keeps their logs, spans, metrics and
// architecture apart, filed by the tab they came from.

interface Row { "message": string; "source": string; "tab"?: string }
interface Architecture { "nodes": { "id": string }[] }

let tabs: Awaited<ReturnType<typeof standInTabs>>;

const queryLogs = async (args: Record<string, unknown>): Promise<Row[]> => (await tabs.call("logs_query", args)).value as Row[];

async function architecture(args: Record<string, unknown> = {}): Promise<{ "isError"?: boolean; "value": Architecture }> {
	const { isError, value } = await tabs.call("architecture_state", args);

	return { "isError": isError, "value": value as Architecture };
}

before(async () => {
	tabs = await standInTabs();
	await tabs.openTab("t1", "worker-a");
	await tabs.openTab("t2", "worker-b");
});

after(async () => {
	await tabs.close();
});

test("each record names the tab it came from, and logs_query can take one tab's", async () => {
	const rows = await until("both tabs' records", async function() {
		const value = await queryLogs({ "source": "root", "textIncludes": "hello from" });

		return value.length === 2
			? value
			: undefined;
	});

	assert.deepEqual(rows.map((row) => [row.message, row.tab ?? ""]).sort(([left], [right]) => left.localeCompare(right)), [
		["hello from t1", "t1"],
		["hello from t2", "t2"]
	]);
	assert.deepEqual((await queryLogs({ "source": "root", "textIncludes": "hello from", "from": "t2" })).map((row) => row.message), ["hello from t2"], "same-named sources, one tab's");
	assert.equal((await tabs.call("logs_query", { "from": "nope" })).isError, true);
});

test("architecture_state shows one tab's contexts, never the two merged, and asks which when several are connected", async () => {
	const ambiguous = await tabs.call("architecture_state");

	assert.equal(ambiguous.isError, true);
	assert.match(String(ambiguous.value), /several editor tabs/u);

	for (const [tab, mine, theirs] of [
		["t1", "worker-a", "worker-b"],
		["t2", "worker-b", "worker-a"]
	]) {
		const snapshot = await until(`${tab}'s architecture`, async function() {
			const { isError, value } = await architecture({ "tab": tab });

			return isError !== true && value.nodes.some((node) => node.id === mine)
				? value
				: undefined;
		});
		const ids = snapshot.nodes.map((node) => node.id);

		assert.ok(ids.includes("root"), `${tab}: ${ids.join(", ")}`);
		assert.ok(!ids.includes(theirs), `${tab} shows the other tab's ${theirs}: ${ids.join(", ")}`);
	}
});

test("spans_query keeps two tabs' same-id spans apart, and takes one tab's", async () => {
	interface Span { "name"?: string; "open": boolean; "tab"?: string }

	const spans = await until("both tabs' spans", async function() {
		const value = (await tabs.call("spans_query", { "name": "load" })).value as Span[];

		return value.length === 2
			? value
			: undefined;
	});

	assert.deepEqual(spans.map((span) => [span.tab, span.open]).sort(([left], [right]) => String(left).localeCompare(String(right))), [
		["t1", true],
		["t2", true]
	]);
	assert.deepEqual(((await tabs.call("spans_query", { "name": "load", "from": "t2" })).value as Span[]).map((span) => span.tab), ["t2"]);
});

test("logs_wait with a tab waits for that tab's record, not the other's", async () => {
	const waiting = tabs.call("logs_wait", { "textIncludes": "ping", "from": "t2", "timeoutMs": 5000 });

	await new Promise((resolve) => {
		setTimeout(resolve, 100);
	});

	for (const tab of ["t1", "t2"]) {
		tabs.roots.get(tab).publish("$sys.log.root", {
			"kind": "log",
			"level": "info",
			"message": "ping from " + tab,
			"context": { "source": "root" },
			"time": Date.now(),
			"depth": 0
		});
	}

	const value = (await waiting).value as Row;

	assert.deepEqual([value.message, value.tab], ["ping from t2", "t2"]);
});

test("metrics_query summarizes one tab's metrics plane, two tabs' same-named sources kept apart", async () => {
	interface Series { "series": string; "latest": number; "samples": number; "points"?: [number, number][] }

	assert.equal((await tabs.call("metrics_query")).isError, true, "several tabs: which?");

	// Each tab's root samples its gauges once a second; here, a few readings each (until debug-mcp's interest reaches them).
	const series = await until("both tabs' samples", async function() {
		for (const [tab, root] of tabs.roots) {
			root.publish("$sys.metrics.root", {
				"source": "root",
				"t": Date.now(),
				"values": {
					"memory.total": tab === "t1"
						? 100
						: 200,
					"spans.sw/cdn.errors": 0
				}
			});
		}

		const [t1, t2] = await Promise.all(["t1", "t2"].map(async (tab) => (await tabs.call("metrics_query", { "tab": tab, "match": "memory", "points": 5 })).value as Series[]));

		return Array.isArray(t1) && Array.isArray(t2) && t1[0]?.samples >= 2 && t2[0]?.samples >= 2
			? { "t1": t1, "t2": t2 }
			: undefined;
	});

	assert.deepEqual(series.t1.map((row) => [row.series, row.latest]), [
		["root:memory.total", 100]
	]);
	assert.deepEqual(series.t2.map((row) => [row.series, row.latest]), [
		["root:memory.total", 200]
	]);
	assert.ok((series.t1[0].points?.length ?? 0) >= 2, "points when asked");
	assert.deepEqual(((await tabs.call("metrics_query", { "tab": "t1", "match": "spans" })).value as Series[]).map((row) => row.series), ["root:spans.sw/cdn.errors"]);
});

test("once a tab goes, its architecture goes with it, and the one left needs no `tab`", async () => {
	tabs.sockets.get("t1")?.close();
	await until("one tab left", async () => (tabs.debugMcp.linkCount() === 1
		? true
		: undefined));

	const { isError, value } = await architecture();

	assert.notEqual(isError, true, JSON.stringify(value));
	assert.ok(value.nodes.some((node) => node.id === "worker-b"));
	assert.equal(tabs.debugMcp.archOf("t1"), undefined);
	// Its records stay, still filed under it.
	assert.deepEqual((await queryLogs({ "from": "t1", "textIncludes": "hello from" })).map((row) => row.message), ["hello from t1"]);
});
