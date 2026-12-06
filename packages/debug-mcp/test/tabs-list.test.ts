import * as assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHub } from "@brianjenkins94/hub";
import { until } from "@brianjenkins94/util/until";

import { OBSERVABILITY_PROTOCOL, TAB_LEAVING } from "../../observability/src/tabs";
import { standInTabs } from "./stand-in-tabs";

interface Listed { "tab"?: string; "silent"?: boolean; "gone"?: string; "outdated"?: string }

let tabs: Awaited<ReturnType<typeof standInTabs>>;

const listed = async (): Promise<Listed[]> => (await tabs.call("tabs_list")).value as Listed[];

// The tabs listed once every one of `names` has answered (discovery answers once a page's interest has reached debug-mcp).
async function listing(names: string[]): Promise<Listed[]> {
	return until("each tab listed", async function() {
		const now = await listed();

		return names.every((name) => now.some((entry) => entry.tab === name && entry.gone === undefined))
			? now
			: undefined;
	});
}

before(async () => {
	tabs = await standInTabs();
	await tabs.openTab("t1", "worker-a");
	await tabs.openTab("t2", "worker-b");
});

after(async () => {
	await tabs.close();
});

test("tabs_list names each tab linked, and tree_state shows each tab's contexts apart, or one tab's", async () => {
	interface Tree { "sources": { "source": string; "tab"?: string }[]; "openSpans": { "name"?: string; "tab"?: string }[] }

	assert.deepEqual((await listing(["t1", "t2"])).map((entry) => entry.tab).sort((left, right) => left.localeCompare(right)), ["t1", "t2"]);

	const all = (await tabs.call("tree_state")).value as Tree;

	assert.deepEqual(all.sources.filter((row) => row.source === "root").map((row) => row.tab ?? "").sort((left, right) => left.localeCompare(right)), ["t1", "t2"], "one `root` per tab, not one merged");

	const one = (await tabs.call("tree_state", { "from": "t1" })).value as Tree;

	assert.deepEqual([
		...new Set(one.sources.map((row) => row.tab))
	], ["t1"]);
	assert.deepEqual(one.openSpans.map((span) => [span.name, span.tab]), [
		["load", "t1"]
	]);
});

test("a linked tab that doesn't answer in time (its page busy) is listed as silent, not left out", async () => {
	// (a page linked whose hub never answers discovery: a long task, a load)
	await tabs.connect(createHub({ "id": "root" }), "busy");

	const now = await listed();

	assert.deepEqual(now.filter((entry) => entry.silent !== true && entry.gone === undefined).map((entry) => entry.tab).sort((left, right) => left.localeCompare(right)), ["t1", "t2"]);
	assert.equal(now.filter((entry) => entry.silent === true).length, 1, JSON.stringify(now));
	tabs.sockets.get("busy")?.close();
});

test("a tab that went says how: its page said it was going (a reload, a close), or its link dropped without a word (a crash)", async () => {
	await tabs.openTab("t3", "worker-c", OBSERVABILITY_PROTOCOL);
	await tabs.openTab("t4", "worker-d", OBSERVABILITY_PROTOCOL);
	await listing(["t3", "t4"]);

	// (t3's page going: its pagehide's last word, then the browser closes its socket; t4's renderer dies, its socket with it)
	tabs.roots.get("t3").publish(TAB_LEAVING, { "tab": "t3" });
	tabs.sockets.get("t3")?.close();
	tabs.sockets.get("t4")?.close();

	const gone = await until("both gone", async function() {
		const now = (await listed()).filter((entry) => entry.gone !== undefined);

		return ["t3", "t4"].every((tab) => now.some((entry) => entry.tab === tab))
			? now
			: undefined;
	});

	assert.deepEqual(gone.map((entry) => [entry.tab, entry.gone]).sort(([left], [right]) => left.localeCompare(right)), [
		["t3", "left"],
		["t4", "crashed"]
	]);
});

test("tabs_list says when a page is newer than this debug-mcp, and what to do", async () => {
	await tabs.openTab("new", "worker-new", OBSERVABILITY_PROTOCOL + 1);

	const newer = (await listing(["new"])).find((entry) => entry.tab === "new");

	assert.match(newer?.outdated ?? "", /restart/u);
});
