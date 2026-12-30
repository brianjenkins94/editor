import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";

// What a build was made from and what it made, each file by its size and when it last changed, and the names in each
// folder of our own it read from, as a file added there may be found before another: kept beside Vite's own cache, so the
// dev server starts on what's built when nothing has changed since.
interface Kept { "read": Record<string, string>; "folders": Record<string, string>; "made": Record<string, string> }

const CACHE = url.fileURLToPath(new URL("../node_modules/.vite/", import.meta.url));

function stampOf(file: string): string | undefined {
	try {
		const stat = fs.statSync(file);

		return stat.isFile()
			? `${stat.size}:${stat.mtimeMs}`
			: undefined;
	} catch {
		return undefined;
	}
}

const stampsOf = (files: string[]): Record<string, string> => Object.fromEntries(files.map((file) => [file, stampOf(file)]).filter(([, stamp]) => stamp !== undefined));

const isOurs = (file: string): boolean => !/[\\/]node_modules[\\/]/u.test(file);

// Those of the files saved after `since`.
export function savedSince(files: Iterable<string>, since: number): string[] {
	return [...files].filter((file) => isOurs(file) && Number(stampOf(file)?.split(":")[1] ?? 0) > since);
}

function namesIn(folder: string): string {
	try {
		return fs.readdirSync(folder).toSorted().join("/");
	} catch {
		return "";
	}
}

// Kept unless one of its files changed as it was built, which it may have read before that.
export function keepBuilt(name: string, since: number, read: string[], made: string[], cache = CACHE): void {
	const kept: Kept = {
		"read": stampsOf(read),
		"folders": Object.fromEntries([...new Set(read.filter(isOurs).map((file) => path.dirname(file)))].map((folder) => [folder, namesIn(folder)])),
		"made": stampsOf(made)
	};

	if (Object.values(kept.read).some((stamp) => Number(stamp.split(":")[1]) >= since)) {
		dropBuilt(name, cache);

		return;
	}

	fs.mkdirSync(cache, { "recursive": true });
	fs.writeFileSync(path.join(cache, `built-${name}.json`), JSON.stringify(kept));
}

export function dropBuilt(name: string, cache = CACHE): void {
	const file = path.join(cache, `built-${name}.json`);

	if (fs.existsSync(file)) {
		fs.writeFileSync(file, "");
	}
}

// The files of ours a build was made from, if it's as it would be built now.
export function keptBuilt(name: string, cache = CACHE): string[] | undefined {
	let kept: Kept;

	try {
		kept = JSON.parse(fs.readFileSync(path.join(cache, `built-${name}.json`))) as Kept;
	} catch {
		return undefined;
	}

	const isAsKept = [kept.read, kept.made].every((stamps) => Object.entries(stamps).every(([file, stamp]) => stampOf(file) === stamp)) &&
		Object.entries(kept.folders).every(([folder, names]) => namesIn(folder) === names);

	return isAsKept
		? Object.keys(kept.read).filter(isOurs)
		: undefined;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const folder = await fs.mkdtemp(path.join((await import("node:os")).tmpdir(), "kept-"));
	const source = path.join(folder, "source.ts");
	const made = path.join(folder, "out", "made.js");
	const built = (): void => {
		keepBuilt("a", Date.now() + 1000, [source], [made], path.join(folder, "cache"));
	};
	const kept = (): string[] | undefined => keptBuilt("a", path.join(folder, "cache"));

	try {
		fs.mkdirSync(path.dirname(made));
		fs.mkdirSync(path.join(folder, "cache"));
		fs.writeFileSync(source, "1");
		fs.writeFileSync(made, "1");
		assert.equal(kept(), undefined);
		built();
		assert.deepEqual(kept(), [source]);

		// What it's made from changed, what it made is gone, or there's another file beside what it read: it's built again.
		fs.writeFileSync(source, "12");
		assert.equal(kept(), undefined);
		built();
		await fs.rm(made);
		assert.equal(kept(), undefined);
		built();
		fs.writeFileSync(path.join(folder, "source.js"), "1");
		assert.equal(kept(), undefined);

		// One of its files changed after the build began.
		keepBuilt("a", Date.now() - 60_000, [source], [], path.join(folder, "cache"));
		assert.equal(kept(), undefined);
		assert.deepEqual(savedSince([source], Date.now() - 60_000), [source]);
		assert.deepEqual(savedSince([source], Date.now() + 1000), []);
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}
