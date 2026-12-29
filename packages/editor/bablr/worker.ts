import "./fast-freeze";
// (A comment, so sorting leaves the freeze first.)
import type { SpanRef, SpanShape } from "@brianjenkins94/editor-api/spans";
import type { Kept, Parse, ParsedNode } from "./parses";
import { atomsOf, cstSpansAsync, deriveIdentityAsync, follow, pickAnchor } from "@brianjenkins94/bablr-language-ts";
import { OBSERVED, PIPELINE, referTo, resolve } from "@brianjenkins94/editor-api/spans";
import { createHub, portTransport, serve } from "@brianjenkins94/hub";
import { observe } from "@brianjenkins94/observability";
import { carrier, offsetsOf } from "@brianjenkins94/util/silo/carry";
import parseVersion from "editor:bablr-version";
import { NETWORK_PROBES } from "../shared/architecture";
import { blobOid } from "../shared/blob-oid";
import { parser, shapesOf, spansOf } from "./parses";

const hub = createHub({ "id": "bablr" });
// (one of a pool, each asked by its own number, its name's first word: bablr.2.refer; the editor adds which it is after)
const number = /^\d+/u.exec((globalThis as { "name"?: string }).name ?? "")?.[0] ?? "1";

hub.link(portTransport(globalThis));

const { log } = observe(hub, { "network": NETWORK_PROBES });

function done<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.addEventListener("success", () => {
			resolve(request.result);
		});
		request.addEventListener("error", () => {
			reject(request.error ?? new Error("IndexedDB failed"));
		});
	});
}

let released = false;

// (a piece of a file each, about a statement)
const MOST_PARSES = 40_000;

const database = new Promise<IDBDatabase | undefined>((resolve) => {
	try {
		const open = indexedDB.open("bablr", 5);

		open.addEventListener("upgradeneeded", () => {
			for (const name of [...open.result.objectStoreNames]) {
				open.result.deleteObjectStore(name);
			}

			open.result.createObjectStore("parses").createIndex("at", "at");
		});
		open.addEventListener("success", () => {
			open.result.addEventListener("versionchange", () => {
				released = true;
				open.result.close();
			});
			resolve(open.result);
		});
		open.addEventListener("blocked", () => {
			resolve(undefined);
		});
		open.addEventListener("error", () => {
			resolve(undefined);
		});
	} catch {
		resolve(undefined);
	}
}).then(async (db) => {
	if (db !== undefined) {
		const tidying = db.transaction("parses", "readwrite");
		const parses = tidying.objectStore("parses");

		for (const key of await done(parses.getAllKeys()) as string[]) {
			if (!key.startsWith(parseVersion + "/")) {
				parses.delete(key);
			}
		}

		const over = await done(parses.count()) - MOST_PARSES;

		if (over > 0) {
			for (const key of await done(parses.index("at").getAllKeys(null, over))) {
				parses.delete(key);
			}
		}

		tidying.commit();
	}

	return db;
}).catch(() => undefined);

const kept: Kept = {
	"get": async (key) => {
		const db = await database;

		if (db === undefined || released) {
			return undefined;
		}

		const reading = db.transaction("parses");
		const found = done(reading.objectStore("parses").get(key) as IDBRequest<{ "bytes": ArrayBuffer } | undefined>);

		// (now, as a write's is: what's not kept is parsed from here, and every worker's write would wait for that)
		reading.commit();

		return (await found)?.bytes;
	},
	"put": async (key, bytes) => {
		const db = await database;

		if (db !== undefined && !released) {
			const writing = db.transaction("parses", "readwrite");
			const put = done(writing.objectStore("parses").put({
				"at": Date.now(),
				"bytes": bytes
			}, key));

			// (now, not once this worker is next idle: only one write is open at a time, so while it parsed on, every other
			// worker's would wait for it, and they'd parse no faster than one)
			writing.commit();
			await put;
		}
	}
};

let parsed = { "bytes": 0, "spans": 0 };

const parse = parser({
	"version": parseVersion,
	"kept": kept,
	"log": log,
	"parse": async function(source, signal) {
		const { spans } = await cstSpansAsync(source, "Program", { "signal": signal });

		parsed.bytes += source.length;
		parsed.spans += spans.length;

		return spans;
	}
});

// Each answer says how much was parsed for it, the rest having been kept, so the pool knows a parse's pace. (it asks one
// thing of a worker at a time)
function answer(name: string, handler: (args: unknown, context: { "signal": AbortSignal }) => Promise<object>): void {
	serve(hub, `bablr.${number}.${name}`, async function(args, context) {
		parsed = { "bytes": 0, "spans": 0 };

		const answered = await handler(args, context);

		return { ...answered, "parsed": parsed };
	});
}

function spansFor(signal: AbortSignal) {
	return async (source: string): Promise<{ "spans": unknown[] }> => {
		const parsed = await parse(source, signal);

		if ("why" in parsed) {
			throw new Error(parsed.why);
		}

		return spansOf(parsed);
	};
}

answer("parse", async (args, { signal }) => {
	const { source } = (args ?? {}) as { "source"?: unknown };

	if (typeof source !== "string") {
		throw new TypeError("bablr.parse takes { source }");
	}

	return parse(source, signal);
});

answer("verdict", async (args, { signal }) => {
	const { contents } = args as { "contents": string[] };

	return log.span("editor.bablr.worker.verdict", {
		"count": contents.length,
		"bytes": contents.reduce((total, text) => total + text.length, 0)
	}, async (span) => {
		try {
			const result = await deriveIdentityAsync(contents, {
				"signal": signal,
				"parse": spansFor(signal)
			}) as { "verdict": string; "changedNodeIds": string[]; "changedLines"?: number[] };

			span.end({ "op": result.verdict });

			return { "verdict": result.verdict, "changedNodeIds": result.changedNodeIds, "changedLines": result.changedLines ?? [] };
		} catch (error) {
			if (signal.aborted) {
				throw error;
			}

			span.end({ "op": "unparsable" });

			return { "verdict": "unparsable", "changedNodeIds": [], "changedLines": [] };
		}
	});
});

answer("spans", async (args, { signal }) => {
	const { source } = args as { "source": string };

	if (source === "") {
		return { "spans": [] };
	}

	const parsed = await parse(source, signal);

	return "why" in parsed
		? { "unparsable": parsed.why }
		: {
				"spans": parsed.nodes.filter((node) => node.type !== null).map(({ id, type, start, end }) => ({
					"id": id,
					"type": type,
					"start": start,
					"end": end
				}))
			};
});

answer("refer", async (args, { signal }) => {
	const { source, ranges, file } = args as { "source": string; "ranges": { "start": number; "end": number }[]; "file": string };

	if (source === "") {
		return {
			"refs": ranges.map(() => null)
		};
	}

	const parsed = await parse(source, signal);

	if ("why" in parsed) {
		return { "unparsable": parsed.why };
	}

	const shapes = shapesOf(parsed);

	return {
		"refs": ranges.map((range) => {
			const id = pickAnchor(shapes, range.start, range.end);

			return (id === undefined
				? undefined
				: referTo(shapes, id, file, parsed.blob)) ?? null;
		})
	};
});

async function reidentify(baseline: string, now: Parse & { "nodes": ParsedNode[] }, span: string, signal: AbortSignal): Promise<{ "id": string; "how": "kept" | "replaced" } | undefined> {
	const was = await parse(baseline, signal);
	const index = "nodes" in was
		? was.nodes.findIndex((node) => node.id === span)
		: -1;
	const found = "nodes" in was && index !== -1
		? follow(atomsOf(spansOf(was)), atomsOf(spansOf(now)), index)
		: undefined;

	return found === undefined
		? undefined
		: { "id": now.nodes[found.to].id, "how": found.how };
}

type Elsewhere = Map<string, { "file": string; "shape": SpanShape; "shapes": SpanShape[]; "blob": string }>;

// Each span of the other files, by its id, where it's first found: where a span that moved out of its file went.
async function elsewhereOf(others: Record<string, string>, signal: AbortSignal): Promise<Elsewhere> {
	const elsewhere: Elsewhere = new Map();

	for (const [path, text] of Object.entries(others)) {
		const theirs = await parse(text, signal);

		if ("nodes" in theirs) {
			const theirShapes = shapesOf(theirs);

			for (const shape of theirShapes) {
				if (!elsewhere.has(shape.id)) {
					elsewhere.set(shape.id, {
						"file": path,
						"shape": shape,
						"shapes": theirShapes,
						"blob": theirs.blob
					});
				}
			}
		}
	}

	return elsewhere;
}

// Where a ref is now: on its span, or where a span like it is, in this file or another, or found again by the diff
// from its baseline.
async function resolutionOf(ref: SpanRef, { file, parsed, shapes, ids, baselines, elsewhere, observed, types, carry }: { "file": string; "parsed": Parse & { "nodes": ParsedNode[] }; "shapes": SpanShape[]; "ids": Set<string>; "baselines": Record<string, string>; "elsewhere": Elsewhere; "observed": boolean; "types": Record<string, { "inferred"?: string; "observed"?: string[] }>; "carry": (placed: SpanRef["placed"]) => { "start": number; "end": number } | null | undefined }, signal: AbortSignal): Promise<unknown> {
	const carried = carry(ref.placed);

	// (one whose lines changed since it ran isn't the code that ran: its id may name other code now, so it isn't looked for)
	if (carried === null) {
		return { "status": "orphaned", "alternatives": [] };
	}

	const baseline = ref.baseline === undefined
		? undefined
		: baselines[ref.baseline.blob];
	const reidentified = !observed && baseline !== undefined && !ids.has(ref.span)
		? await reidentify(baseline, parsed, ref.span, signal)
		: undefined;
	const resolution = resolve(ref, {
		"file": file,
		"shapes": shapes,
		"types": (id: string) => types[id],
		...carried === undefined
			? {}
			: { "carried": carried },
		...elsewhere.size === 0
			? {}
			: {
					"elsewhere": (id: string) => elsewhere.get(id)
				},
		...reidentified === undefined
			? {}
			: {
					"reidentified": reidentified
				}
	}, observed
		? OBSERVED
		: PIPELINE);
	const at = resolution.status === "attached"
		? undefined
		: resolution.candidate;
	const there = at === undefined || at.file === file
		? { "shapes": shapes, "blob": parsed.blob }
		: elsewhere.get(at.span);

	return {
		...resolution,
		...at === undefined || there === undefined
			? {}
			: {
					"ref": referTo(there.shapes, at.span, at.file, there.blob)
				}
	};
}

answer("resolve", async (args, { signal }) => {
	const { source, file, refs, "baselines": fromGit = {}, texts = [], others = {}, observed = false, types = {} } = args as { "source": string; "file": string; "refs": SpanRef[]; "baselines"?: Record<string, string>; "texts"?: string[]; "others"?: Record<string, string>; "observed"?: boolean; "types"?: Record<string, { "inferred"?: string; "observed"?: string[] }> };

	if (source === "") {
		return {
			"resolutions": refs.map(() => ({ "status": "orphaned", "alternatives": [] }))
		};
	}

	const parsed = await parse(source, signal);

	if ("why" in parsed) {
		return { "unparsable": parsed.why };
	}

	const baselines: Record<string, string> = { ...fromGit };

	for (const text of texts) {
		baselines[await blobOid(text)] = text;
	}

	const shapes = shapesOf(parsed);
	const ids = new Set(shapes.map((shape) => shape.id));
	const elsewhere = !observed && refs.some((ref) => !ids.has(ref.span))
		? await elsewhereOf(others, signal)
		: new Map() as Elsewhere;

	const carriers = new Map<string, ((place: string) => string | undefined) | undefined>();
	const offsets = offsetsOf(source);

	// Where a kept place is in this text: carried from the version it names, if that version's text is here (this one,
	// or one from git); null where its lines changed since.
	function carry(placed: SpanRef["placed"]) {
		if (placed === undefined) {
			return undefined;
		}

		if (!carriers.has(placed.version)) {
			const was = placed.version === parsed.blob
				? source
				: baselines[placed.version];

			carriers.set(placed.version, was === undefined
				? undefined
				: carrier(was, source));
		}

		const carried = carriers.get(placed.version);

		if (carried === undefined) {
			return undefined;
		}

		const at = carried(placed.at);

		return at === undefined
			? null
			: offsets(at);
	}

	const resolutions = [];

	for (const ref of refs) {
		resolutions.push(await resolutionOf(ref, {
			"file": file,
			"parsed": parsed,
			"shapes": shapes,
			"ids": ids,
			"baselines": baselines,
			"elsewhere": elsewhere,
			"observed": observed,
			"types": types,
			"carry": carry
		}, signal));
	}

	return { "resolutions": resolutions };
});
