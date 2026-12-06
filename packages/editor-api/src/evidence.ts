/**
 * The runtime evidence kept for a file, as the insights surfaces show it (RUNTIME-EVIDENCE.md): this machine's runs,
 * every count (`.silo/local/evidence/<user>/<environment>/<file>.jsonl`), and every other user's and environment's as
 * committed (`.silo/evidence/…`, what was seen: util's `stableOf`), folded together — `coarse` where any of it is a
 * committed line, which says what ran and how, and on how many runs at least, not how often — and this machine's
 * samples of the values themselves (`.silo/local/samples/<file>.jsonl`). Read where the layout puts them, rather than searched
 * for, and again when they change.
 *
 * Evidence is an observed span annotation (packages/editor/RUNTIME-EVIDENCE.md, *Durable annotations on spans*): each span is found in the document as it is now by the
 * editor's BABLR, by its id alone (the bridge's `editor.annotations.resolve`), and one that isn't there fades rather
 * than being looked for. A file BABLR's grammar doesn't take yet has none.
 */
import type { Observation, Reacher, StableChange, StableObservation } from "@brianjenkins94/util/silo/evidence";
import type * as vscodeApi from "vscode";
import { isEntry } from "@brianjenkins94/util/env";
import { observedRef } from "@brianjenkins94/util/silo/annotations";
import { parseEvidence, parseReachers, parseSamples, parseStable, stableChanges } from "@brianjenkins94/util/silo/evidence";
import { LOCAL_DIR, SILO_DIR } from "@brianjenkins94/util/silo/layout";
import { annotations } from "./annotations";

/** What every run observed at one span, folded: strict counts summed, faded runs summed, the latest report's time. */
export interface SpanEvidence {
	/** `claimed`: a committed line claims it never ran (util's `claimOf`), on counts past the claim bar; a quick fix on
	 *  coarse evidence needs one, as it does `value`'s and `branch`'s. `by`: the tests and ways in whose latest runs
	 *  reached it, by their keys (util's `reachKey`, D-10). */
	"reached"?: { "ever": number; "runs": number; "lastAt": string; "coarse"?: true; "claimed"?: true; "by"?: string[] };
	/** `coarse`: some of it is a committed line, so `seen`, `nullish` and each tag's count are each run floor's (how
	 *  many runs at least), not how many values. */
	"value"?: { "seen": number; "nullish": number; "tags": Record<string, number>; "ever": number; "runs": number; "lastAt": string; "coarse"?: true; "claimed"?: true };
	/** `coarse`: some of it is a committed line, so an arm's count says it was taken, not how often. */
	"branch"?: { "arms": number[]; "ever": number; "runs": number; "lastAt": string; "coarse"?: true; "claimed"?: true };
	/** Where a function's time went in the runs that profiled it (a preview's CPU profile): its own (`selfMs`), with what
	 *  it called (`totalMs`), how long those profiles sampled (`profiledMs`), each faded, so its share is `selfMs /
	 *  profiledMs`; and who called it and what it called, by name, each by its ms. */
	"time"?: { "selfMs": number; "totalMs": number; "profiledMs": number; "callers": Record<string, number>; "callees": Record<string, number>; "runs": number; "lastAt": string };
	/** A few of the values themselves, as this machine saw them. */
	"samples"?: (string | number | boolean)[];
}

/** A span with evidence, where it is in the document now: offsets, and its node type when BABLR said. */
export interface Placed { "start": number; "end": number; "type"?: string; "evidence": SpanEvidence }

/** What runs did at a span that they hadn't by the last commit (util's `stableChanges`), where it is in the document. */
export interface PlacedChange { "start": number; "end": number; "type"?: string; "change": StableChange }

// A test is named by its titles; what else reaches code, by its facet: Run File's `run|<entry>`, a way in's `command|<id>`.
export const isTestReacher = (name: string): boolean => !/^[a-z][a-z ]*\|/u.test(name);

export interface EvidenceStore {
	/** The evidence placed in `document` as it is now; undefined when it was edited while being placed, or BABLR can't
	 *  parse it as it is (mid-edit, often) — keep what's drawn: a newer look follows. Empty when there's none, or no
	 *  editor BABLR to place it. */
	"placed": (document: vscodeApi.TextDocument) => Promise<Placed[] | undefined>;
	/** The evidence placed in `text`, a file's as it is on disk (one no editor has open): none when it can't be. */
	"placedIn": (file: string, text: string) => Promise<Placed[]>;
	/** Every file with evidence, workspace-relative. */
	"files": () => Promise<string[]>;
	// Each test's latest reacher: what its latest run reached, in whichever environment's list (`.silo/evidence/<user>/<environment>.jsonl`).
	"tests": () => Promise<Reacher[]>;
	/** The evidence diff: what runs did in `document` that they hadn't by the last commit — each partition's committed
	 *  lines at HEAD against the working tree's — placed in it as it is now. Undefined as `placed` is; empty outside a
	 *  repository, or with nothing changed. */
	"changes": (document: vscodeApi.TextDocument) => Promise<PlacedChange[] | undefined>;
	/** A file's evidence (or samples) changed: the workspace-relative path. */
	"onDidChange": vscodeApi.Event<string>;
}

/** The later of a known report time (if any) and a new one. */
function latest(known: string | undefined, reported: string): string {
	return known !== undefined && known > reported
		? known
		: reported;
}

// What reached a span, as two sources of its evidence say it: both's.
function byOf(before: string[] | undefined, more: string[] | undefined): { "by"?: string[] } {
	const by = [
		...new Set([
			...before ?? [],
			...more ?? []
		])
	].toSorted();

	return by.length === 0
		? {}
		: { "by": by };
}

function foldReached(known: SpanEvidence, observation: Extract<Observation, { "kind": "reached" }>): SpanEvidence {
	const before = known.reached;

	return {
		...known,
		"reached": {
			"ever": (before?.ever ?? 0) + observation.ever,
			"runs": (before?.runs ?? 0) + observation.runs,
			"lastAt": latest(before?.lastAt, observation.lastAt),
			...byOf(before?.by, observation.by)
		}
	};
}

function foldValue(known: SpanEvidence, observation: Extract<Observation, { "kind": "value" }>): SpanEvidence {
	const before = known.value;
	const tags = { ...before?.tags };

	for (const [tag, count] of Object.entries(observation.tags)) {
		tags[tag] = (tags[tag] ?? 0) + count;
	}

	return {
		...known,
		"value": {
			"seen": (before?.seen ?? 0) + observation.seen,
			"nullish": (before?.nullish ?? 0) + observation.nullish,
			"tags": tags,
			"ever": (before?.ever ?? 0) + observation.ever,
			"runs": (before?.runs ?? 0) + observation.runs,
			"lastAt": latest(before?.lastAt, observation.lastAt)
		}
	};
}

function foldBranch(known: SpanEvidence, observation: Extract<Observation, { "kind": "branch" }>): SpanEvidence {
	const before = known.branch;
	const arms = Array.from({
		"length": Math.max(before?.arms.length ?? 0, observation.arms.length)
	}, (_, arm) => (before?.arms[arm] ?? 0) + (observation.arms[arm] ?? 0));

	return {
		...known,
		"branch": {
			"arms": arms,
			"ever": (before?.ever ?? 0) + observation.ever,
			"runs": (before?.runs ?? 0) + observation.runs,
			"lastAt": latest(before?.lastAt, observation.lastAt)
		}
	};
}

/** `one`'s and `other`'s ms by name, summed. */
function addMs(one: Record<string, number>, other: Record<string, number>): Record<string, number> {
	const sum = { ...one };

	for (const [name, ms] of Object.entries(other)) {
		sum[name] = (sum[name] ?? 0) + ms;
	}

	return sum;
}

function foldTime(known: SpanEvidence, observation: Extract<Observation, { "kind": "time" }>): SpanEvidence {
	const before = known.time;

	return {
		...known,
		"time": {
			"selfMs": (before?.selfMs ?? 0) + observation.w,
			"totalMs": (before?.totalMs ?? 0) + observation.totalMs,
			"profiledMs": (before?.profiledMs ?? 0) + observation.profiledMs,
			"callers": addMs(before?.callers ?? {}, observation.callers),
			"callees": addMs(before?.callees ?? {}, observation.callees),
			"runs": (before?.runs ?? 0) + observation.runs,
			"lastAt": latest(before?.lastAt, observation.lastAt)
		}
	};
}

/** Whether `stable`, or what was known before it, claims what its kind can (util's `Claim`). A claim one partition
 *  makes and another's line contradicts stays claimed: the contradiction is in the folded counts, which a fix reads too. */
function claimed(before: { "claimed"?: true } | undefined, stable: StableObservation, claim: StableObservation["claim"]): { "claimed"?: true } {
	return before?.claimed === true || stable.claim === claim
		? { "claimed": true }
		: {};
}

function stableReached(known: SpanEvidence, stable: Extract<StableObservation, { "kind": "reached" }>): SpanEvidence {
	const before = known.reached;

	return {
		...known,
		"reached": {
			"ever": (before?.ever ?? 0) + (stable.ran ? stable.runs : 0),
			"runs": (before?.runs ?? 0) + stable.runs,
			"lastAt": before?.lastAt ?? "",
			"coarse": true,
			...claimed(before, stable, "neverRan"),
			...byOf(before?.by, stable.by)
		}
	};
}

function stableValue(known: SpanEvidence, stable: Extract<StableObservation, { "kind": "value" }>): SpanEvidence {
	const before = known.value;
	const tags = { ...before?.tags };

	for (const tag of stable.tags) {
		tags[tag] = (tags[tag] ?? 0) + stable.runs;
	}

	return {
		...known,
		"value": {
			"seen": (before?.seen ?? 0) + stable.runs,
			"nullish": (before?.nullish ?? 0) + (stable.nullish ? stable.runs : 0),
			"tags": tags,
			"ever": (before?.ever ?? 0) + stable.runs,
			"runs": (before?.runs ?? 0) + stable.runs,
			"lastAt": before?.lastAt ?? "",
			"coarse": true,
			...claimed(before, stable, "neverNullish")
		}
	};
}

function stableBranch(known: SpanEvidence, stable: Extract<StableObservation, { "kind": "branch" }>): SpanEvidence {
	const before = known.branch;
	const arms = Array.from({
		"length": Math.max(before?.arms.length ?? 0, ...stable.taken.map((arm) => arm + 1))
	}, (_, arm) => (before?.arms[arm] ?? 0) + (stable.taken.includes(arm)
		? 1
		: 0));

	return {
		...known,
		"branch": {
			"arms": arms,
			"ever": (before?.ever ?? 0) + stable.runs,
			"runs": (before?.runs ?? 0) + stable.runs,
			"lastAt": before?.lastAt ?? "",
			"coarse": true,
			...claimed(before, stable, "onlyArm")
		}
	};
}

/** A committed line (what was seen, on `runs` runs at least) added to what's known of its span, as coarse evidence. */
function foldStable(known: SpanEvidence, stable: StableObservation): SpanEvidence {
	switch (stable.kind) {
		case "reached":
			return stableReached(known, stable);

		case "value":
			return stableValue(known, stable);

		case "branch":
			return stableBranch(known, stable);

		// (what's shown of a function's calls isn't back yet)
		case "purity":
		default:
			return known;
	}
}

/** `observation` added to what's known of its span. */
function fold(known: SpanEvidence, observation: Observation): SpanEvidence {
	switch (observation.kind) {
		case "reached":
			return foldReached(known, observation);

		case "value":
			return foldValue(known, observation);

		case "branch":
			return foldBranch(known, observation);

		case "time":
			return foldTime(known, observation);

		// (what's shown of a function's calls isn't back yet)
		case "purity":
		default:
			return known;
	}
}

/** The store, through `vscode` — the extension API of the realm it runs in (an extension's, or core's: the workbench's
 *  own, for the notes margin's coverage) — its watchers and emitter disposed with `subscriptions`. */
export function evidenceStore(vscode: typeof vscodeApi, subscriptions: { "dispose": () => unknown }[]): EvidenceStore {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file("/workspace");
	const text = async (uri: vscodeApi.Uri): Promise<string> => Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => new TextDecoder().decode(bytes), () => "");
	const folders = async (uri: vscodeApi.Uri): Promise<string[]> => Promise.resolve(vscode.workspace.fs.readDirectory(uri)).then((entries) => entries.filter(([, type]) => type === vscode.FileType.Directory).map(([name]) => name), () => []);
	/** Each file's evidence, by workspace-relative path: read when first wanted, again when it changes. */
	const byFile = new Map<string, Promise<Map<string, SpanEvidence>>>();
	/** Each document's placed evidence, for the version it was placed in: the surfaces on one store share one placing. */
	const placings = new Map<string, { "version": number; "placed": Promise<Placed[] | undefined> }>();
	const changed = new vscode.EventEmitter<string>();

	const evidenceOf = (file: string): Promise<Map<string, SpanEvidence>> => {
		let known = byFile.get(file);

		if (known === undefined) {
			known = (async () => {
				const bySpan = new Map<string, SpanEvidence>();
				const evidence = vscode.Uri.joinPath(root, `${SILO_DIR}/evidence`);
				const local = vscode.Uri.joinPath(root, `${LOCAL_DIR}/evidence`);
				/** The partitions this machine has every count of: their committed lines say less of the same runs. */
				const counted = new Set<string>();

				for (const user of await folders(local)) {
					for (const environment of await folders(vscode.Uri.joinPath(local, user))) {
						const observations = parseEvidence(await text(vscode.Uri.joinPath(local, user, environment, `${file}.jsonl`)));

						if (observations.length > 0) {
							counted.add(`${user}/${environment}`);
						}

						for (const observation of observations) {
							bySpan.set(observation.span, fold(bySpan.get(observation.span) ?? {}, observation));
						}
					}
				}

				for (const user of await folders(evidence)) {
					for (const environment of await folders(vscode.Uri.joinPath(evidence, user))) {
						const committed = counted.has(`${user}/${environment}`)
							? ""
							: await text(vscode.Uri.joinPath(evidence, user, environment, `${file}.jsonl`));

						// (an earlier silo committed every count: its lines fold as they did)
						for (const observation of parseEvidence(committed)) {
							bySpan.set(observation.span, fold(bySpan.get(observation.span) ?? {}, observation));
						}

						for (const stable of parseStable(committed)) {
							bySpan.set(stable.span, foldStable(bySpan.get(stable.span) ?? {}, stable));
						}
					}
				}

				for (const { span, values } of parseSamples(await text(vscode.Uri.joinPath(root, `${LOCAL_DIR}/samples/${file}.jsonl`)))) {
					const known = bySpan.get(span);

					if (known !== undefined) {
						known.samples = values;
					}
				}

				return bySpan;
			})().catch(() => new Map<string, SpanEvidence>());
			byFile.set(file, known);
		}

		return known;
	};

	/** `file`'s evidence placed in `text`: each span found there by its id (lost — or moved to another file — it fades:
	 *  new runs make new evidence). Undefined when `text` can't be parsed as it is: nothing's lost, it can't be told. */
	const placeIn = async (file: string, text: string): Promise<Placed[] | undefined> => {
		const known = await evidenceOf(file);

		if (known.size === 0) {
			return [];
		}

		const spans = [
			...known.keys()
		];
		const answer = await annotations(vscode.commands).resolve(text, file, spans.map((span) => observedRef(span, file)), { "observed": true });

		if ("unparsable" in answer) {
			return undefined;
		}

		const found = "value" in answer
			? answer.value
			: [];

		return spans.flatMap((span, index) => {
			const at = found[index]?.candidate;

			return at?.start === undefined || at.end === undefined || at.file !== file
				? []
				: [
						{
							"start": at.start,
							"end": at.end,
							...at.type === undefined
								? {}
								: { "type": at.type },
							"evidence": known.get(span)
						}
					];
		});
	};

	/** Where `spans` are in `text` now (`file`'s): each one's place, or undefined where it isn't; undefined in all when
	 *  `text` can't be parsed as it is. */
	const whereIn = async (file: string, text: string, spans: string[]): Promise<({ "start": number; "end": number; "type"?: string } | undefined)[] | undefined> => {
		const answer = await annotations(vscode.commands).resolve(text, file, spans.map((span) => observedRef(span, file)), { "observed": true });

		if ("unparsable" in answer) {
			return undefined;
		}

		const found = "value" in answer
			? answer.value
			: [];

		return spans.map((_, index) => {
			const at = found[index]?.candidate;

			return at?.start === undefined || at.end === undefined || at.file !== file
				? undefined
				: {
						"start": at.start,
						"end": at.end,
						...at.type === undefined
							? {}
							: { "type": at.type }
					};
		});
	};

	const changesIn = async (document: vscodeApi.TextDocument): Promise<PlacedChange[] | undefined> => {
		const file = vscode.workspace.asRelativePath(document.uri, false);
		const evidence = vscode.Uri.joinPath(root, `${SILO_DIR}/evidence`);
		const changes: StableChange[] = [];

		for (const user of await folders(evidence)) {
			for (const environment of await folders(vscode.Uri.joinPath(evidence, user))) {
				const path = `${SILO_DIR}/evidence/${user}/${environment}/${file}.jsonl`;
				const working = await text(vscode.Uri.joinPath(evidence, user, environment, `${file}.jsonl`));
				const head = working === ""
					? ""
					: await Promise.resolve(vscode.commands.executeCommand<{ "head"?: string } | undefined>("editor.git.file", path)).then((answer) => answer?.head ?? "", () => "");

				if (head !== "" && head !== working) {
					changes.push(...stableChanges(parseStable(head), parseStable(working)));
				}
			}
		}

		if (changes.length === 0) {
			return [];
		}

		const { version } = document;
		const places = await whereIn(file, document.getText(), changes.map((change) => change.span));

		return places === undefined || document.version !== version
			? undefined
			: changes.flatMap((change, index) => {
					const at = places[index];

					return at === undefined
						? []
						: [
								{ ...at, "change": change }
							];
				});
	};

	const place = async (document: vscodeApi.TextDocument): Promise<Placed[] | undefined> => {
		const { version } = document;
		const placed = await placeIn(vscode.workspace.asRelativePath(document.uri, false), document.getText());

		return document.version === version
			? placed
			: undefined;
	};

	/** The files under one environment's evidence folder: `<file>.jsonl`, at any depth. */
	const evidenceFiles = async (folder: vscodeApi.Uri, prefix = ""): Promise<string[]> => {
		const entries = await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).catch(() => [] as [string, vscodeApi.FileType][]);

		return (await Promise.all(entries.map(async ([name, type]) => {
			if (type === vscode.FileType.Directory) {
				return evidenceFiles(vscode.Uri.joinPath(folder, name), `${prefix}${name}/`);
			}

			return name.endsWith(".jsonl")
				? [prefix + name.slice(0, -".jsonl".length)]
				: [];
		}))).flat();
	};

	const watchers = [`**/${SILO_DIR}/evidence/**/*.jsonl`, `**/${LOCAL_DIR}/evidence/**/*.jsonl`, `**/${LOCAL_DIR}/samples/**/*.jsonl`].map((glob) => vscode.workspace.createFileSystemWatcher(glob));
	const onChange = (uri: vscodeApi.Uri): void => {
		// `.silo/[local/]evidence/<user>/<environment>/<file>.jsonl` or `.silo/local/samples/<file>.jsonl` → <file>
		const file = /\/\.silo\/(?:(?:local\/)?evidence\/[^/]+\/[^/]+|local\/samples)\/(.+)\.jsonl$/u.exec(uri.path)?.[1];

		if (file !== undefined) {
			byFile.delete(file);
			placings.clear();
			changed.fire(file);
		}
	};

	subscriptions.push(changed, ...watchers, ...watchers.flatMap((watcher) => [
		watcher.onDidCreate(onChange),
		watcher.onDidChange(onChange),
		watcher.onDidDelete(onChange)
	]));

	return {
		"placed": async (document) => {
			const key = document.uri.toString();
			let placing = placings.get(key);

			if (placing?.version !== document.version) {
				placing = {
					"version": document.version,
					"placed": place(document)
				};
				placings.set(key, placing);
			}

			return placing.placed;
		},
		"placedIn": async (file, text) => await placeIn(file, text) ?? [],
		"tests": async function() {
			const evidence = vscode.Uri.joinPath(root, `${SILO_DIR}/evidence`);
			const latest = new Map<string, Reacher>();

			for (const user of await folders(evidence)) {
				const listed = await Promise.resolve(vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(evidence, user))).catch(() => [] as [string, vscodeApi.FileType][]);

				for (const [name] of listed.filter(([each, type]) => type === vscode.FileType.File && each.endsWith(".jsonl"))) {
					for (const reacher of parseReachers(await text(vscode.Uri.joinPath(evidence, user, name))).filter((each) => isTestReacher(each.name) && (latest.get(each.key)?.at ?? "") < each.at)) {
						latest.set(reacher.key, reacher);
					}
				}
			}

			return [
				...latest.values()
			];
		},
		"changes": changesIn,
		"files": async () => {
			const found = new Set<string>();

			for (const evidence of [
				vscode.Uri.joinPath(root, `${SILO_DIR}/evidence`),
				vscode.Uri.joinPath(root, `${LOCAL_DIR}/evidence`)
			]) {
				for (const user of await folders(evidence)) {
					for (const environment of await folders(vscode.Uri.joinPath(evidence, user))) {
						for (const file of await evidenceFiles(vscode.Uri.joinPath(evidence, user, environment))) {
							found.add(file);
						}
					}
				}
			}

			return [...found].sort();
		},
		"onDidChange": changed.event
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const fs = await import("@brianjenkins94/util/fs");
	const path = await import("node:path");
	const roots: string[] = [];

	const line = (observation: Record<string, unknown>): string => JSON.stringify(observation) + "\n";

	interface Uri { "path": string; "scheme": string; "toString": () => string }

	class EventEmitter<T> {
		public readonly listeners: ((value: T) => void)[] = [];

		public readonly event = (listener: (value: T) => void) => {
			this.listeners.push(listener);

			return {
				"dispose": () => undefined
			};
		};

		public fire(value: T): void {
			for (const listener of this.listeners) {
				listener(value);
			}
		}

		public dispose(): void {
			this.listeners.length = 0;
		}
	}

	// The extension API as evidenceStore uses it, over a workspace in a folder on disk, where `write` puts a file (its
	// path under /workspace); `where` answers resolve for each span id, or "unparsable".
	async function standIn(where: (span: string, file: string) => unknown) {
		const root = await fs.mkdtemp(path.join(fs.tmpdir(), "evidence-"));
		const onDisk = (target: { "path": string }): string => path.join(root, target.path.slice("/workspace".length));
		const uri = (file: string): Uri => ({
			"path": file,
			"scheme": "file",
			"toString": () => `file://${file}`
		});
		const watchers: { "glob": string; "fired": Record<"create" | "change" | "delete", EventEmitter<Uri>> }[] = [];

		roots.push(root);

		const vscode = {
			"Uri": {
				"file": uri,
				"joinPath": (base: Uri, ...parts: string[]) => uri([base.path, ...parts].join("/"))
			},
			"FileType": { "File": 1, "Directory": 2 },
			"EventEmitter": EventEmitter,
			"workspace": {
				"workspaceFolders": [
					{
						"uri": uri("/workspace")
					}
				],
				"asRelativePath": (target: Uri) => target.path.slice("/workspace/".length),
				"fs": {
					"readFile": async (target: Uri) => Promise.resolve(new TextEncoder().encode(fs.readFileSync(onDisk(target)))),
					"readDirectory": async (target: Uri) => Promise.resolve(fs.readdirSync(onDisk(target)).map((name) => [
						name,
						fs.statSync(path.join(onDisk(target), name)).isDirectory()
							? 2
							: 1
					]))
				},
				"createFileSystemWatcher": function(glob: string) {
					const fired = {
						"create": new EventEmitter<Uri>(),
						"change": new EventEmitter<Uri>(),
						"delete": new EventEmitter<Uri>()
					};

					watchers.push({ "glob": glob, "fired": fired });

					return {
						"onDidCreate": fired.create.event,
						"onDidChange": fired.change.event,
						"onDidDelete": fired.delete.event,
						"dispose": () => undefined
					};
				}
			},
			"commands": {
				"executeCommand": async function(command: string, _source: string, file: string, refs: { "span": string }[]) {
					if (command !== "editor.annotations.resolve") {
						return Promise.resolve(undefined);
					}

					const answer = refs.map(({ span }) => where(span, file));

					return Promise.resolve(answer.includes("unparsable")
						? { "unparsable": "rejected root state" }
						: { "value": answer });
				}
			}
		} as unknown as typeof vscodeApi;

		function write(file: string, contents: string): void {
			fs.mkdirSync(path.dirname(onDisk({ "path": file })), { "recursive": true });
			fs.writeFileSync(onDisk({ "path": file }), contents);
		}

		function fire(glob: string, event: "create" | "change" | "delete", file: string): void {
			watchers.find((watcher) => watcher.glob === glob).fired[event].fire(uri(file));
		}

		return { "vscode": vscode, "write": write, "fire": fire };
	}

	const at = (start: number, end: number, file = "src/a.ts") => ({
		"status": "attached",
		"candidate": {
			"file": file,
			"start": start,
			"end": end,
			"type": "Expression"
		}
	});

	try {
		// a file's evidence, every user's runs in every environment folded: counts summed, arms by arm, time with who
		// called it, the latest report's time, and this machine's samples
		{
			const spans = {
				"s1": at(0, 5),
				"s2": at(6, 9),
				"s3": at(10, 20),
				"s4": at(21, 30)
			};
			const { vscode, write } = await standIn((span) => spans[span]);

			write("/workspace/.silo/evidence/ann/node-24/src/a.ts.jsonl", line({
				"kind": "reached",
				"span": "s1",
				"ever": 3,
				"runs": 1.5,
				"lastAt": "2026-11-01"
			}) + line({
				"kind": "value",
				"span": "s2",
				"seen": 4,
				"nullish": 1,
				"tags": { "number": 3, "undefined": 1 },
				"ever": 4,
				"runs": 1,
				"lastAt": "2026-11-01"
			}) + line({
				"kind": "branch",
				"span": "s3",
				"arms": [2, 0],
				"ever": 2,
				"runs": 1,
				"lastAt": "2026-11-01"
			}));
			write("/workspace/.silo/evidence/bo/browser/src/a.ts.jsonl", line({
				"kind": "reached",
				"span": "s1",
				"ever": 1,
				"runs": 1,
				"lastAt": "2026-11-03"
			}) + line({
				"kind": "value",
				"span": "s2",
				"seen": 2,
				"nullish": 0,
				"tags": { "number": 2 },
				"ever": 2,
				"runs": 1,
				"lastAt": "2026-10-30"
			}) + line({
				"kind": "branch",
				"span": "s3",
				"arms": [1, 1, 1],
				"ever": 3,
				"runs": 1,
				"lastAt": "2026-11-02"
			}) + line({
				"kind": "time",
				"span": "s4",
				"w": 5,
				"totalMs": 9,
				"profiledMs": 100,
				"callers": { "main": 9 },
				"callees": { "tax": 4 },
				"runs": 1,
				"lastAt": "2026-11-02"
			}));
			write("/workspace/.silo/evidence/bo/node-24/src/a.ts.jsonl", line({
				"kind": "time",
				"span": "s4",
				"w": 1,
				"totalMs": 2,
				"profiledMs": 50,
				"callers": { "main": 1, "retry": 1 },
				"callees": {},
				"runs": 1,
				"lastAt": "2026-11-04"
			}));
			write("/workspace/.silo/local/samples/src/a.ts.jsonl", line({
				"span": "s2",
				"values": [7, 9]
			}) + line({
				"span": "gone",
				"values": [1]
			}));

			const store = evidenceStore(vscode, []);
			const placed = Object.fromEntries((await store.placedIn("src/a.ts", "the file as it is now")).map(({ start, evidence }) => [start, evidence]));

			assert.deepEqual(placed[0], {
				"reached": { "ever": 4, "runs": 2.5, "lastAt": "2026-11-03" }
			});
			assert.deepEqual(placed[6], {
				"value": {
					"seen": 6,
					"nullish": 1,
					"tags": { "number": 5, "undefined": 1 },
					"ever": 6,
					"runs": 2,
					"lastAt": "2026-11-01"
				},
				"samples": [7, 9]
			});
			assert.deepEqual(placed[10], {
				"branch": {
					"arms": [3, 1, 1],
					"ever": 5,
					"runs": 2,
					"lastAt": "2026-11-02"
				}
			}, "arms added by arm, the longer's kept");
			assert.deepEqual(placed[21], {
				"time": {
					"selfMs": 6,
					"totalMs": 11,
					"profiledMs": 150,
					"callers": { "main": 10, "retry": 1 },
					"callees": { "tax": 4 },
					"runs": 2,
					"lastAt": "2026-11-04"
				}
			});
			assert.deepEqual(await store.files(), ["src/a.ts"]);
		}

		// a span found elsewhere, or not at all, isn't placed; a file BABLR can't parse places nothing, one with no
		// evidence nothing either
		{
			const spans = {
				"s1": at(0, 4),
				"s2": at(5, 9, "src/b.ts"),
				"s3": { "status": "lost" }
			};
			let parsable = true;
			const { vscode, write } = await standIn((span) => (parsable ? spans[span] : "unparsable"));

			write("/workspace/.silo/evidence/ann/node-24/src/a.ts.jsonl", ["s1", "s2", "s3"].map((span) => line({
				"kind": "reached",
				"span": span,
				"ever": 1,
				"runs": 1,
				"lastAt": "2026-11-01"
			})).join(""));

			const store = evidenceStore(vscode, []);

			assert.deepEqual((await store.placedIn("src/a.ts", "text")).map(({ start, end, type }) => [start, end, type]), [
				[0, 4, "Expression"]
			]);
			assert.deepEqual(await store.placedIn("src/none.ts", "text"), []);

			parsable = false;
			assert.deepEqual(await store.placedIn("src/a.ts", "text mid-edit"), []);

			// A document: undefined while it can't be told, so what's drawn stays.
			const document = {
				"uri": vscode.Uri.file("/workspace/src/a.ts"),
				"version": 1,
				"getText": () => "text mid-edit"
			} as unknown as vscodeApi.TextDocument;

			assert.equal(await store.placed(document), undefined);
		}

		// this machine's counts, and someone else's committed lines as what was seen: coarse, never counted twice
		{
			const full = (kind: string, span: string, extra: Record<string, unknown>) => line({
				"kind": kind,
				"span": span,
				"key": "bablr1",
				"w": 4,
				"ever": 4,
				"runs": 4,
				"lastRun": "r4",
				"lastAt": "2026-11-26",
				...extra
			});
			const { vscode, write } = await standIn(() => at(0, 4));

			// Mine, every count, and my committed lines of the same runs, which say less of them.
			write("/workspace/.silo/local/evidence/me/laptop/src/a.ts.jsonl", full("branch", "b", {
				"arms": [0, 4]
			}) + full("reached", "s", {}));
			write("/workspace/.silo/evidence/me/laptop/src/a.ts.jsonl", line({
				"span": "b",
				"key": "bablr1",
				"runs": 3,
				"kind": "branch",
				"taken": [1]
			}) + line({
				"span": "s",
				"key": "bablr1",
				"runs": 3,
				"kind": "reached",
				"ran": true
			}));
			// Someone else's: committed lines only.
			write("/workspace/.silo/evidence/bo/ci/src/a.ts.jsonl", line({
				"span": "b",
				"key": "bablr1",
				"runs": 10,
				"kind": "branch",
				"taken": [0, 1]
			}) + line({
				"span": "v",
				"key": "bablr1",
				"runs": 3,
				"kind": "value",
				"tags": ["string"],
				"nullish": false
			}));

			const placed = await evidenceStore(vscode, []).placedIn("src/a.ts", "text");
			const of = <K extends keyof SpanEvidence>(kind: K): SpanEvidence[K] => placed.find((each) => each.evidence[kind] !== undefined)?.evidence[kind];

			assert.deepEqual(of("reached"), { "ever": 4, "runs": 4, "lastAt": "2026-11-26" }, "mine, counted: my committed line isn't added again");
			assert.deepEqual(of("branch"), {
				"arms": [1, 5],
				"ever": 14,
				"runs": 14,
				"lastAt": "2026-11-26",
				"coarse": true
			}, "mine and bo's: bo's taken arms, as taken");
			assert.deepEqual(of("value"), {
				"seen": 3,
				"nullish": 0,
				"tags": { "string": 3 },
				"ever": 3,
				"runs": 3,
				"lastAt": "",
				"coarse": true
			});
		}

		// a committed claim is claimed; another's line against it stays in the counts, for a fix to see
		{
			const { vscode, write } = await standIn(() => at(0, 4));

			write("/workspace/.silo/evidence/bo/ci/src/a.ts.jsonl", line({
				"span": "v",
				"key": "bablr1",
				"runs": 30,
				"claim": "neverNullish",
				"kind": "value",
				"tags": ["string"],
				"nullish": false
			}) + line({
				"span": "s",
				"key": "bablr1",
				"runs": 30,
				"claim": "neverRan",
				"kind": "reached",
				"ran": false
			}) + line({
				"span": "b",
				"key": "bablr1",
				"runs": 30,
				"kind": "branch",
				"taken": [1]
			}));
			write("/workspace/.silo/evidence/cy/laptop/src/a.ts.jsonl", line({
				"span": "s",
				"key": "bablr1",
				"runs": 3,
				"kind": "reached",
				"ran": true
			}));

			const placed = await evidenceStore(vscode, []).placedIn("src/a.ts", "text");
			const of = <K extends keyof SpanEvidence>(kind: K): SpanEvidence[K] => placed.find((each) => each.evidence[kind] !== undefined)?.evidence[kind];

			assert.deepEqual(of("value"), {
				"seen": 30,
				"nullish": 0,
				"tags": { "string": 30 },
				"ever": 30,
				"runs": 30,
				"lastAt": "",
				"coarse": true,
				"claimed": true
			});
			assert.deepEqual(of("reached"), {
				"ever": 3,
				"runs": 33,
				"lastAt": "",
				"coarse": true,
				"claimed": true
			}, "bo's claim, and cy's run of it: ran, in the counts");
			assert.equal(of("branch").claimed, undefined, "a line without a claim claims nothing");
		}

		// every file with evidence, at any depth and once whoever ran it; a change to one is said, and it's read again
		{
			const { vscode, write, fire } = await standIn(() => at(0, 4));
			const changed = "/workspace/.silo/evidence/ann/node-24/src/a.ts.jsonl";

			write(changed, line({
				"kind": "reached",
				"span": "s1",
				"ever": 1,
				"runs": 1,
				"lastAt": "2026-11-01"
			}));
			write("/workspace/.silo/evidence/bo/browser/src/a.ts.jsonl", "");
			write("/workspace/.silo/evidence/bo/browser/src/deep/b.ts.jsonl", "");
			write("/workspace/.silo/evidence/bo/browser/notes.txt", "");

			const store = evidenceStore(vscode, []);
			const said: string[] = [];

			store.onDidChange((file) => said.push(file));
			assert.deepEqual(await store.files(), ["src/a.ts", "src/deep/b.ts"]);
			assert.equal((await store.placedIn("src/a.ts", "text"))[0].evidence.reached.ever, 1);

			write(changed, line({
				"kind": "reached",
				"span": "s1",
				"ever": 5,
				"runs": 2,
				"lastAt": "2026-11-05"
			}));
			fire("**/.silo/evidence/**/*.jsonl", "change", changed);
			fire("**/.silo/local/samples/**/*.jsonl", "create", "/workspace/.silo/local/samples/src/c.ts.jsonl");
			fire("**/.silo/evidence/**/*.jsonl", "delete", "/workspace/.silo/somewhere-else.jsonl");
			assert.deepEqual(said, ["src/a.ts", "src/c.ts"]);
			assert.equal((await store.placedIn("src/a.ts", "text"))[0].evidence.reached.ever, 5);
		}
	} finally {
		for (const root of roots) {
			await fs.rm(root, { "recursive": true, "force": true });
		}
	}
}
