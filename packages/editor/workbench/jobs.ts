import type { PersistedValue } from "reflow-ts";
import { createEngine, createWorkflow } from "reflow-ts";
import { MemoryStorage } from "reflow-ts/test";

// A step of a job: what `asked` was answered before is answered so again, by any job, without running it.
export type Step = <T extends PersistedValue>(name: string, asked: PersistedValue | undefined, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;

export interface Started { "done": Promise<boolean>; "stop": () => void }

type Kept = Parameters<MemoryStorage["putCachedStep"]>[0];

const KEPT_FOR = "30d";

// (long enough for what waits on it to hear)
const DONE_FOR = "1m";

// (a job tries each statement of a file, some more than once)
const MOST_STEPS = 10_000;

function heard<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise(function(resolve, reject) {
		request.addEventListener("success", function() {
			resolve(request.result);
		});
		request.addEventListener("error", function() {
			reject(request.error);
		});
	});
}

// What's asked outlives the page, and a job doesn't: one a reload ended starts again with a save, and is answered at once
// what it had asked.
class Storage extends MemoryStorage {
	private opened: Promise<IDBDatabase> | undefined;

	public override async getCachedStep(key: string): Promise<Kept | null> {
		return await heard((await this.answers("readonly")).get(key) as IDBRequest<Kept | undefined>) ?? null;
	}

	public override async putCachedStep(entry: Kept): Promise<void> {
		await heard((await this.answers("readwrite")).put(entry));
	}

	public override async deleteExpiredCachedSteps(now: number, limit: number): Promise<number> {
		const answers = await this.answers("readwrite");
		const expired = await heard(answers.index("expiresAt").getAllKeys(IDBKeyRange.upperBound(now), limit));

		await Promise.all(expired.map(async (key) => heard(answers.delete(key))));

		return expired.length;
	}

	private async answers(mode: IDBTransactionMode): Promise<IDBObjectStore> {
		this.opened ??= (async function() {
			const open = indexedDB.open("jobs", 1);

			open.addEventListener("upgradeneeded", function() {
				open.result.createObjectStore("answers", { "keyPath": "key" }).createIndex("expiresAt", "expiresAt");
			});

			const database = await heard(open);

			// (another tab, or the editor's reset, that wants it gone isn't kept waiting)
			database.addEventListener("versionchange", () => {
				database.close();
			});

			return database;
		})();

		return (await this.opened).transaction("answers", mode).objectStore("answers");
	}
}

// Jobs of named steps, one at a time, in the order they're started (F-227). reflow-ts runs them, and nothing else here
// knows it.
export function createJobs(): { "start": (job: (step: Step) => Promise<void>) => Started } {
	const waiting = new Map<string, (step: Step) => Promise<void>>();
	const work = createWorkflow({
		"name": "job",
		"input": {
			"~standard": {
				"version": 1,
				"vendor": "editor",
				"validate": (value: unknown) => ({ "value": value as { "id": string } })
			}
		},
		"concurrency": 1,
		"maxOperations": MOST_STEPS
	}, async function({ input, step }) {
		await waiting.get(input.id)((name, asked, run) => step.run(name, {
			...asked === undefined
				? {}
				: {
						"cache": {
							"ttl": KEPT_FOR,
							"key": () => asked
						}
					},
			"handler": async ({ signal }): Promise<PersistedValue> => run(signal)
		}) as ReturnType<typeof run>);
	});
	const engine = createEngine({
		"storage": new Storage(),
		"workflows": [work],
		"concurrency": 1
	});
	const started = engine.start();

	return {
		"start": function(job) {
			const id = crypto.randomUUID();

			waiting.set(id, job);

			const queued = started.then(async () => engine.enqueue("job", { "id": id }));

			return {
				// (whether it got to its end)
				"done": (async function() {
					try {
						const { status, error } = await engine.waitForRun((await queued).id);

						if (status === "failed") {
							throw new Error(error?.message ?? "The job failed.");
						}

						return status === "completed";
					} finally {
						waiting.delete(id);
						await engine.prune({ "olderThan": DONE_FOR });
					}
				})(),
				"stop": function() {
					void queued.then(async ({ "id": run }) => engine.cancel(run));
				}
			};
		}
	};
}
