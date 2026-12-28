import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";

type Heard = (file: string, kind: number) => void;

// (the part of TypeScript's project service that holds the files it was given the text of, which it doesn't watch)
interface Service { "getScriptInfo": (file: string) => { "isScriptOpen": () => boolean } | undefined; "closeClientFile": (file: string) => void }

// (TypeScript's FileWatcherEventKind)
const CHANGED = 1;
const DELETED = 2;

// What typescript-eslint would have watched, had it watched anything, by path (build/eslint.ts).
export const watching = {
	"files": new Map<string, Set<Heard>>(),
	"folders": new Map<string, Set<Heard>>(),
	"service": undefined as Service | undefined,
	"on": (watched: Map<string, Set<Heard>>) => function(at: string, heard: Heard): { "close": () => void } {
		if (!watched.has(at)) {
			watched.set(at, new Set());
		}

		watched.get(at).add(heard);

		return {
			"close": function() {
				watched.get(at)?.delete(heard);
			}
		};
	}
};

// A file was changed, made or deleted.
export function tell(file: string): void {
	const kind = fs.existsSync(file)
		? CHANGED
		: DELETED;

	// (one linted before, as it was then: read again from the disk)
	if (watching.service?.getScriptInfo(file)?.isScriptOpen() === true) {
		watching.service.closeClientFile(file);
	}

	const known = [...watching.files.get(file) ?? []];

	for (const heard of known) {
		heard(file, kind);
	}

	// (one that isn't watched is new to it, and may be what an import didn't find)
	let folder = known.length === 0 || kind === DELETED
		? path.posix.dirname(file)
		: "/";

	while (folder !== "/") {
		for (const heard of [...watching.folders.get(folder) ?? []]) {
			heard(file, kind);
		}

		folder = path.posix.dirname(folder);
	}
}
