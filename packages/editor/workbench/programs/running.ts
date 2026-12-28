import type { Hub } from "@brianjenkins94/hub";
import type { RunInfo } from "../../shared/runs";
import { serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

export interface RunHandle {
	"id": string;
	"update": (change: Partial<Pick<RunInfo, "port" | "served" | "title" | "kind" | "runtime" | "tests" | "waits" | "said" | "done" | "of">>) => void;
	"say": (text: string) => void;
	"end": (exitCode: number, stopped?: boolean) => void;
}

export interface RunRegistry {
	// (listed under the id it's kept under, when it's kept: F-40's one place for a run)
	"start": (run: Pick<RunInfo, "title" | "kind" | "cwd" | "origin" | "port" | "entry" | "runtime">, stop: () => void, restart?: () => void, id?: string) => RunHandle;
	"list": () => RunInfo[];
	"stop": (id: string) => boolean;
	"restart": (id: string) => void;
	"runningService": (matches: (run: RunInfo) => boolean) => RunInfo | undefined;
	"follow": (id: string, listener: (text: string) => void) => () => void;
	"onEnd": (listener: (run: RunInfo) => void) => () => void;
	"onChange": (listener: () => void) => () => void;
	// (the editor drew nothing from `at` for `ms`: what of it fell in each run is that run's, even one that ended before
	// it was told)
	"froze": (at: number, ms: number) => void;
}

const KEEP_ENDED = 10;

const KEEP_SAID = 64_000;

function endedState(exitCode: number, stopped: boolean): RunInfo["state"] {
	if (stopped) {
		return "stopped";
	}

	return exitCode === 0
		? "exited"
		: "failed";
}

export function createRunRegistry(hub: Hub): RunRegistry {
	const running = new Map<string, { "info": RunInfo; "stop": () => void; "restart"?: () => void; "said": string; "followers": Set<(text: string) => void> }>();
	const ended: RunInfo[] = [];
	const endListeners = new Set<(run: RunInfo) => void>();
	const changeListeners = new Set<() => void>();

	// (a run started or ended, or what's listed of it changed, as when it began to serve)
	function changed() {
		for (const listener of changeListeners) {
			try {
				listener();
			} catch { /* a listener's failure isn't the run's */ }
		}
	}

	const list = (): RunInfo[] => [
		...[
			...running.values()
		].map((run) => run.info).sort((left, right) => right.startedAt - left.startedAt),
		...ended
	].map((info) => ({ ...info }));

	const registry: RunRegistry = {
		"start": (run, stop, restart, id = crypto.randomUUID()) => {
			const info: RunInfo = {
				...run,
				"id": id,
				"state": "running",
				"startedAt": Date.now()
			};

			const entry = {
				"info": info,
				"stop": stop,
				"restart": restart,
				"said": "",
				"followers": new Set<(text: string) => void>()
			};

			running.set(id, entry);
			hub.publish("session.event", { "name": "run.started", "detail": info.kind });
			changed();

			return {
				"id": id,
				"update": (change) => {
					if (running.has(id)) {
						Object.assign(info, change);
						changed();
					}
				},
				"say": (text) => {
					entry.said = (entry.said + text).slice(-KEEP_SAID);

					for (const follower of entry.followers) {
						follower(text);
					}
				},
				"end": (exitCode, stopped = false) => {
					if (!running.delete(id)) {
						return;
					}

					Object.assign(info, {
						"state": endedState(exitCode, stopped),
						"endedAt": Date.now(),
						"exitCode": exitCode
					});
					hub.publish("session.event", { "name": "run.ended", "detail": info.state });
					ended.unshift(info);
					ended.length = Math.min(ended.length, KEEP_ENDED);
					changed();

					for (const listener of endListeners) {
						try {
							listener({ ...info });
						} catch { /* a listener's failure isn't the run's */ }
					}
				}
			};
		},
		"list": list,
		"stop": (id) => {
			const run = running.get(id);

			if (run === undefined) {
				return false;
			}

			run.stop();

			return true;
		},
		"restart": (id) => {
			running.get(id)?.restart?.();
		},
		"runningService": (matches) => [
			...running.values()
		].map((run) => run.info).find((info) => info.kind === "service" && matches(info)),
		"follow": (id, listener) => {
			const run = running.get(id);

			if (run === undefined) {
				return () => undefined;
			}

			if (run.said !== "") {
				listener(run.said);
			}

			run.followers.add(listener);

			return () => {
				run.followers.delete(listener);
			};
		},
		"onEnd": (listener) => {
			endListeners.add(listener);

			return () => {
				endListeners.delete(listener);
			};
		},
		"onChange": (listener) => {
			changeListeners.add(listener);

			return () => {
				changeListeners.delete(listener);
			};
		},
		"froze": (at, ms) => {
			for (const info of [
				...[
					...running.values()
				].map((run) => run.info),
				...ended
			]) {
				const during = Math.min(at + ms, info.endedAt ?? Infinity) - Math.max(at, info.startedAt);

				if (during > 0) {
					info.frozeMs = Math.round((info.frozeMs ?? 0) + during);
				}
			}
		}
	};

	serve(hub, "runs.list", () => list());
	serve(hub, "runs.stop", (args) => {
		const { id } = (args ?? {}) as { "id"?: unknown };

		return typeof id === "string" && registry.stop(id);
	});

	return registry;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub } = await import("@brianjenkins94/hub");
	const runs = createRunRegistry(createHub({ "id": "running" }));
	const start = (title: string) => runs.start({
		"title": title,
		"kind": "task",
		"cwd": "/workspace",
		"origin": { "other": "test" }
	}, () => undefined);
	const frozeMs = (id: string): number | undefined => runs.list().find((run) => run.id === id).frozeMs;

	// How long the editor froze while a run went is the run's, only the part inside it, and a run that ended before the
	// frame was told still has its part. One that started after has none.
	const first = start("first");
	const { startedAt } = runs.list()[0];

	runs.froze(startedAt - 100, 300);
	assert.equal(frozeMs(first.id), 200);
	await new Promise((resolve) => {
		setTimeout(resolve, 20);
	});
	first.end(0);

	const { endedAt } = runs.list()[0];
	const second = start("second");

	runs.froze(endedAt - 10, 10);
	assert.equal(frozeMs(first.id), 210);
	assert.equal(frozeMs(second.id), undefined);
	second.end(0);
}
