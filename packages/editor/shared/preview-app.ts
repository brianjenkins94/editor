import type { Hub, Transport } from "@brianjenkins94/hub";
import type { LogRecord } from "@brianjenkins94/util/logger";
import { createHub, createRpcClient, serve } from "@brianjenkins94/hub";
import { LOG_BACKLOG, LOG_SUBJECT, METRICS_SUBJECT, PAGE_TOOL, PAGE_TOOLS, PAGE_TOOLS_CHANGED, TAB_DISCOVER, TAB_HERE, TAB_LEAVING, tagBySubject } from "@brianjenkins94/observability";
import { isEntry } from "@brianjenkins94/util/env";

// (a tool's own time is the caller's to keep: debug-mcp cancels, and the cancel is passed on)
const CALL = { "timeoutMs": Number.POSITIVE_INFINITY, "waitForResponderMs": 2000 };
const READ = { "timeoutMs": 5000, "waitForResponderMs": 2000 };

// An app in a preview window, joined to the editor through a hub of its own: its logs, spans and metrics go on under
// `scope`, its window's, and its page tools are served as its tab's. Nothing else crosses, either way, so it can't answer or
// hear what the editor's contexts say to each other (D-56).
export function joinApp(hub: Hub, transport: Transport, scope: string, onRecord: (record: LogRecord) => void): () => void {
	const app = createHub({ "id": "preview-app" });
	const rpc = createRpcClient(app);
	const served = new Map<string, () => void>();
	const under = (source: unknown): string => `${scope}/${String(source)}`;

	function take(data: unknown, subject?: string): void {
		const { "context": { source = "app", ...context } = {}, ...record } = tagBySubject(data as LogRecord, subject ?? "") as LogRecord & { "context"?: Record<string, unknown> };
		const { attrs, message } = record as { "attrs"?: Record<string, unknown>; "message"?: string };

		// (an error nothing handled, which the page's tap says too, with where it was thrown)
		if (attrs?.["src"] !== undefined || message?.startsWith("unhandledrejection: ") === true) {
			return;
		}

		const named = {
			...record,
			"context": {
				...context,
				"source": under(source)
			}
		} as LogRecord;

		hub.publish(`${LOG_SUBJECT}.${under(source)}`, named);
		onRecord(named);
	}

	async function serveTools(tab: string): Promise<void> {
		const specs = await rpc.request(`${PAGE_TOOLS}.${tab}`, undefined, READ) as { "name": string }[];

		for (const name of [
			`${PAGE_TOOLS}.${tab}`,
			...specs.map((spec) => `${PAGE_TOOL}.${spec.name}.${tab}`)
		]) {
			if (!served.has(name)) {
				served.set(name, serve(hub, name, async (args, { signal, progress }) => rpc.request(name, args, { ...CALL, "signal": signal, "onProgress": progress })));
			}
		}

		hub.publish(PAGE_TOOLS_CHANGED, { "tab": tab });
	}

	const offs = [
		app.subscribe(`${LOG_SUBJECT}.>`, function(data, { subject }) {
			take(data, subject);
		}),
		app.subscribe(LOG_BACKLOG, function(data) {
			for (const record of data as unknown[]) {
				take(record);
			}
		}),
		app.subscribe(`${METRICS_SUBJECT}.>`, function(data) {
			const sample = data as { "source": string };

			hub.publish(`${METRICS_SUBJECT}.${under(sample.source)}`, {
				...sample,
				"source": under(sample.source)
			});
		}),
		app.subscribe(TAB_HERE, function(data) {
			hub.publish(TAB_HERE, { ...data as object, "preview": true, "scope": scope });
		}),
		app.subscribe(TAB_LEAVING, function(data) {
			hub.publish(TAB_LEAVING, data);
		}),
		// (which tab's changed, a link that's just up doesn't say: it's asked)
		app.subscribe(PAGE_TOOLS_CHANGED, function(data) {
			const { tab } = data as { "tab"?: string };

			if (tab === undefined) {
				app.publish(TAB_DISCOVER, {});
			} else {
				void serveTools(tab).catch(() => undefined);
			}
		}),
		app.subscribe(TAB_HERE, function(data) {
			const { tab } = data as { "tab": string };

			if (!served.has(`${PAGE_TOOLS}.${tab}`)) {
				void serveTools(tab).catch(() => undefined);
			}
		}),
		hub.subscribe(TAB_DISCOVER, function(data) {
			app.publish(TAB_DISCOVER, data);
		}),
		app.link(transport)
	];

	return function() {
		for (const off of [
			...offs,
			...served.values()
		]) {
			off();
		}

		rpc.dispose();
		hub.publish(PAGE_TOOLS_CHANGED, {});
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { portTransport } = await import("@brianjenkins94/hub");
	const { linkPreviewHost, relayLoggerToHub, servePageToolSet } = await import("@brianjenkins94/observability");
	const { until } = await import("@brianjenkins94/util/until");

	const editor = createHub({ "id": "shell" });
	const page = createHub({ "id": "game" });
	const heard: string[] = [];
	const shown: string[] = [];
	const { port1, port2 } = new MessageChannel();

	(globalThis as Record<string, unknown>)["__editorTap"] = {
		"window": "preview:5173~1",
		"connect": () => port1
	};
	editor.subscribe(`${LOG_SUBJECT}.>`, function(data, { subject }) {
		const { message, kind } = data as LogRecord;

		if (kind === "log") {
			heard.push(`${subject} ${message}`);
		}
	});

	// An app that logs before it joins, joins, and serves a tool: the editor hears it under its window, once each.
	const log = relayLoggerToHub(page, "game");

	log.info("before");
	linkPreviewHost(page);
	// (as servePageTools has a page answer)
	page.subscribe(TAB_DISCOVER, (data) => { page.publish(TAB_HERE, { ...data as object, "tab": "t1" }); });
	servePageToolSet(page, "t1", [
		{
			"name": "game_state",
			"description": "",
			"inputSchema": { "type": "object" },
			"handler": (args) => ({ "asked": args })
		}
	]);

	const leave = joinApp(editor, portTransport(port2), "preview:5173~1", function(record) {
		if (record.kind === "log") {
			shown.push(record.message);
		}
	});

	await until("both of its records", () => heard.length >= 1);
	log.info("after");
	await until("the second record", () => heard.length >= 2);
	assert.deepEqual(heard, ["$sys.log.preview:5173~1/game before", "$sys.log.preview:5173~1/game after"]);
	assert.deepEqual(shown, ["before", "after"]);

	const here: unknown[] = [];
	const client = createRpcClient(editor);

	editor.subscribe(TAB_HERE, (data) => here.push(data));
	editor.publish(TAB_DISCOVER, { "query": "q" });
	await until("its tab", () => here.length > 0);
	assert.deepEqual(here, [
		{
			"query": "q",
			"tab": "t1",
			"preview": true,
			"scope": "preview:5173~1"
		}
	]);

	assert.deepEqual(await client.request("tool.game_state.t1", { "a": 1 }, READ), {
		"asked": { "a": 1 }
	});

	// What the editor's contexts say to each other doesn't reach it, nor can it say what they'd take as their own.
	const overheard: unknown[] = [];
	const taken: unknown[] = [];

	page.subscribe("git.>", (data) => overheard.push(data));
	serve(page, "git.status", () => "the app's");
	editor.subscribe("preview.close", (data) => taken.push(data));
	page.publish("preview.close", { "port": 5173 });
	editor.publish("git.changed", {});
	await assert.rejects(client.request("git.status", undefined, { "timeoutMs": 300, "waitForResponderMs": 200 }), /no responder/u);
	assert.deepEqual([overheard, taken], [[], []]);

	// Its window closed, its tools are gone.
	leave();
	await assert.rejects(client.request("tool.game_state.t1", {}, { "timeoutMs": 300, "waitForResponderMs": 100 }), /no responder/u);
	port1.close();
	port2.close();
}
