import { MemoryStorage } from "reflow-ts/test";

type Kept = Parameters<MemoryStorage["putCachedStep"]>[0];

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

// The storage of util's jobs in the editor (F-227). What's asked outlives the page, and a job doesn't: one a reload ended starts again with a save, and is answered at once
// what it had asked.
export class KeptAnswers extends MemoryStorage {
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
