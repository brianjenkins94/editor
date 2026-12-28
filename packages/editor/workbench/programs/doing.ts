import type { AskEvent } from "@brianjenkins94/editor-api";
import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { Doing } from "../../shared/doing";
import type { RunInfo } from "../../shared/runs";
import type { RunRegistry } from "./running";
import { serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { sleep } from "@brianjenkins94/util/sleep";
import { DOING, DOING_OPEN, DOING_STOP } from "../../shared/doing";

// (what's over sooner isn't worth a look)
const NOTICED_MS = 1000;

const TOLD_EVERY_MS = 100;

const FROZE_MS = 100;

const TYPESCRIPT_MS = 120_000;

const TYPED = new Set([
	"javascript",
	"javascriptreact",
	"typescript",
	"typescriptreact"
]);

const others = new Map<string, Doing>();
const stoppers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

// Something under way that isn't a run, by a name of its own: what it is now, or nothing once it's over.
export function does(id: string, what: Omit<Doing, "id" | "since"> | undefined): void {
	if (what === undefined) {
		others.delete(id);
	} else {
		others.set(id, {
			...what,
			"id": id,
			"since": others.get(id)?.since ?? Date.now()
		});
	}

	for (const listener of listeners) {
		listener();
	}
}

// Something the editor loads, until it has.
export function loading(title: string, until: Promise<unknown>): void {
	does(title, { "title": title, "state": "loading" });

	const over = (): void => {
		does(title, undefined);
	};

	until.then(over, over);
}

// Something the editor does because it was asked to, until it's done: it says how far it is, and one given a signal it
// heeds is stopped from the list.
export async function under<T>(title: string, work: (far: (done: number, of: number) => void, signal: AbortSignal) => Promise<T>, { stops = false } = {}): Promise<T> {
	const id = `under:${crypto.randomUUID()}`;
	const stopper = new AbortController();
	const say = (far?: Pick<Doing, "done" | "of">): void => {
		does(id, {
			"title": title,
			"state": "running",
			...far,
			...stops && { "stops": true }
		});
	};

	say();
	stoppers.set(id, stopper);

	try {
		return await work((done, of) => { say({ "done": done, "of": of }); }, stopper.signal);
	} finally {
		stoppers.delete(id);
		does(id, undefined);
	}
}

function saysOf({ state, waits, said, frozeMs = 0, exitCode }: RunInfo): string | undefined {
	const says = [
		...state === "running" && waits !== undefined
			? [`waiting for ${waits}`]
			: [],
		...state === "failed"
			? [`failed with ${String(exitCode)}`]
			: [],
		...said === undefined
			? []
			: [said],
		...frozeMs < FROZE_MS
			? []
			: [`the editor froze ${(frozeMs / 1000).toFixed(1)} s`]
	];

	return says.length === 0
		? undefined
		: says.join(", ");
}

function ofRun(run: RunInfo): Doing {
	return {
		"id": run.id,
		"title": run.title,
		"state": run.state === "running" && run.waits !== undefined
			? "waiting"
			: run.state,
		"since": run.startedAt,
		"endedAt": run.endedAt,
		"says": saysOf(run),
		"done": run.done,
		"of": run.of,
		...run.kind === "service" && { "serves": true },
		...run.state === "running" && { "stops": true }
	};
}

// What's under way (F-228): the runs, and what others say they're doing, told to the shell as it changes.
export function serveDoing(hub: Hub, runs: Pick<RunRegistry, "list" | "onChange" | "stop">): void {
	let telling: ReturnType<typeof setTimeout> | undefined;
	let at = Infinity;

	function tell(): void {
		const now = Date.now();
		const all = [
			...others.values(),
			...runs.list().map(ofRun)
		];
		const young = all.filter(({ state, since, endedAt }) => endedAt === undefined && state !== "yours" && now - since < NOTICED_MS);

		at = Infinity;
		hub.publish(DOING, all.filter((each) => !young.includes(each)));

		if (young.length > 0) {
			soon(Math.min(...young.map(({ since }) => since)) + NOTICED_MS - now);
		}
	}

	function soon(ms: number): void {
		if (Date.now() + ms < at) {
			at = Date.now() + ms;
			clearTimeout(telling);
			telling = setTimeout(tell, ms);
		}
	}

	const changed = (): void => {
		soon(TOLD_EVERY_MS);
	};

	listeners.add(changed);
	runs.onChange(changed);
	serve(hub, DOING_STOP, function(id) {
		const stopper = stoppers.get(id as string);

		return stopper === undefined
			? runs.stop(id as string)
			: stopper.abort();
	});
	// (the shell may not be linked yet)
	void hub.whenInterested(DOING, 60_000).then(tell);
}

// (its server says what's wrong in a file once it's loaded the project the file is in, and nothing, or an error, before.
// VS Code lets only some requests by, and answers any other with nothing)
async function typescriptLoaded(vscode: typeof vscodeApi, file: vscodeApi.Uri): Promise<void> {
	for (const until = Date.now() + TYPESCRIPT_MS; Date.now() < until;) {
		const answer = await Promise.resolve(vscode.commands.executeCommand<{ "body"?: unknown } | undefined>("typescript.tsserverRequest", "semanticDiagnosticsSync", { "file": file })).catch(() => undefined);

		if (answer?.body !== undefined) {
			return;
		}

		await sleep(NOTICED_MS);
	}
}

export function installDoing(vscode: typeof vscodeApi, hub: Hub, runs: RunRegistry): void {
	serveDoing(hub, runs);

	// (not the long frames the shell measures: only the tab's top window is told of those)
	if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
		new PerformanceObserver(function(list) {
			for (const { startTime, duration } of list.getEntries()) {
				runs.froze(performance.timeOrigin + startTime, duration);
			}
		}).observe({ "type": "longtask" });
	}

	hub.subscribe(DOING_OPEN, function(opens) {
		const { path, line } = opens as Doing["opens"];

		void vscode.window.showTextDocument(vscode.Uri.file(path), {
			"selection": new vscode.Range(line, 0, line, 0)
		});
	});
	// (an extension of the editor's own, in a realm of its own, says so by command, whose undefined comes as null)
	vscode.commands.registerCommand("editor.does", (id: string, what: Parameters<typeof does>[1] | null) => { does(id, what ?? undefined); });

	const typed = vscode.workspace.onDidOpenTextDocument(watch);

	function watch(document: vscodeApi.TextDocument): void {
		if (document.uri.scheme === "file" && TYPED.has(document.languageId)) {
			typed.dispose();
			loading("Loading TypeScript", typescriptLoaded(vscode, document.uri));
		}
	}

	vscode.workspace.textDocuments.find((document) => {
		watch(document);

		return document.uri.scheme === "file" && TYPED.has(document.languageId);
	});

	// (a run stopped at a call goes on once it's answered, or ends)
	const asked = (session: string): string => `ask:${session}`;

	vscode.debug.onDidReceiveDebugSessionCustomEvent(function({ session, event, body }) {
		if (event === "ask") {
			const { file, line, callee, resource } = body as AskEvent;

			does(asked(session.id), {
				"title": `May ${callee} reach ${resource}?`,
				"state": "yours",
				"says": "answer it in the Margin",
				"opens": { "path": file, "line": line }
			});
		}
	});
	vscode.debug.onDidChangeActiveStackItem(function(item) {
		if (item === undefined && vscode.debug.activeDebugSession !== undefined) {
			does(asked(vscode.debug.activeDebugSession.id), undefined);
		}
	});
	vscode.debug.onDidTerminateDebugSession(function({ id }) {
		does(asked(id), undefined);
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, createRpcClient } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const { createRunRegistry } = await import("./running");
	const hub = createHub({ "id": "doing" });
	const runs = createRunRegistry(hub);
	let told: Doing[] = [];

	hub.subscribe(DOING, function(doing) {
		told = doing as Doing[];
	});
	serveDoing(hub, runs);

	// what's over within a second is never told of as under way, and what goes on is, with what it waits on and how far it is
	const slow = Promise.withResolvers<void>();
	const run = runs.start({
		"title": "Test add.ts",
		"kind": "task",
		"cwd": "/workspace",
		"origin": { "other": "test" }
	}, () => undefined);

	loading("Quick", sleep(50));
	loading("Slow", slow.promise);
	run.update({ "waits": "its turn" });
	await sleep(300);
	assert.deepEqual(told, []);
	await until("both", () => told.length === 2 || undefined);
	assert.deepEqual(told.map(({ title, state, says }) => [title, state, says]), [
		["Slow", "loading", undefined],
		["Test add.ts", "waiting", "waiting for its turn"]
	]);
	slow.resolve();
	run.update({ "waits": undefined, "done": 3, "of": 9 });
	await until("one", () => told.length === 1 || undefined);
	assert.deepEqual([told[0].state, told[0].done, told[0].of], ["running", 3, 9]);

	// what waits on the person is told at once
	does("yours", { "title": "2 suggestions", "state": "yours" });
	await until("it", () => told.length === 2 || undefined, { "timeoutMs": 500 });
	run.end(0);
	await until("it ended", () => told[1].state === "exited" || undefined);
	does("yours", undefined);

	// what the editor was asked to do says how far it is, stops from the list, and is gone once it's over
	const asked = under("Checking", async function(far, signal) {
		far(1, 4);
		await new Promise((resolve) => { signal.addEventListener("abort", resolve); });

		return "stopped";
	}, { "stops": true });
	const checking = await until("it", () => told.find(({ title }) => title === "Checking"));

	assert.deepEqual([checking.done, checking.of, checking.stops], [1, 4, true]);
	await createRpcClient(hub).request(DOING_STOP, checking.id);
	assert.equal(await asked, "stopped");
	await until("it's gone", () => !told.some(({ title }) => title === "Checking") || undefined);
}
