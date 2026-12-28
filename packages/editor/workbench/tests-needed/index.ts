import type { Hub, ServeContext } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Reacher, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type * as vscodeApi from "vscode";
import type { Change, Selection, Statics } from "../../shared/test-selection";
import type { GitReader } from "../git/git-service";
import { latestOutcome } from "@brianjenkins94/backlog";
import { evidenceStore } from "@brianjenkins94/editor-api/evidence";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { allRuns } from "@brianjenkins94/util/silo/runs";
import { alignedRows, hunksOf } from "../../shared/git-hunks";
import { CODE, CONFIG, isTestFile, selectionOf, staticsOf } from "../../shared/test-selection";

const RUN_MS = 300_000;

const EXCLUDED = "**/{node_modules,.*}/**";

// A test as the selection knows it, `<file> › <titles>`, and as its runs are kept, `<file>#<titles>`.
const selectedId = (reacher: Pick<Reacher, "file" | "name">): string => `${reacher.file} › ${reacher.name}`;

const keptId = (reacher: Pick<Reacher, "file" | "name">): string => `${reacher.file}#${reacher.name}`;

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;

// The lines a change touches, from 0, on both sides: what it took away of the last commit's, and what it put in the
// working tree's. A side with no lines (a pure insertion or removal) is the line it's at.
function changedLines(head: string, working: string): [number, number][] {
	return hunksOf("", head, working, alignedRows(head, working)).flatMap((hunk) => [hunk.head, hunk.working].map((side): [number, number] => (side.lines === 0
		? [
				Math.max(0, side.start - 1),
				side.start
			]
		: [side.start - 1, side.start + side.lines - 2])));
}

export interface NeededTest { "id": string; "file": string; "outcome"?: string; "stale": boolean; "reaches": string[] }

// What a change since the last commit needs (F-70): each test picked, and why each changed file picked what it did.
export interface Needed { "tests": NeededTest[]; "changed": string[]; "why": Selection[] }

export interface TestRan { "id": string; "outcome": string; "ms"?: number; "before"?: string }

export interface FileRan { "file": string; "exit"?: number; "tests": TestRan[]; "output"?: string[]; "asking"?: unknown; "running"?: string; "stopped"?: true }

// What running test files came to: each file's run, then what wasn't run because one was stopped, or stopped asking.
export interface Ran { "files": FileRan[]; "left": string[] }

interface FileAnswer { "exit"?: number; "output"?: string[]; "asking"?: unknown; "running"?: string; "stopped"?: true; "tests"?: { "id": string; "outcome": string; "ms"?: number }[] }

export function installTestsNeeded(vscode: typeof vscodeApi, hub: Hub, git: GitReader, log: Logger): void {
	const rpc = createRpcClient(hub);
	const store = evidenceStore(vscode, []);
	const root = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file("/workspace");
	const decoder = new TextDecoder();
	const read = async (path: string): Promise<string> => Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, path))).then((bytes) => decoder.decode(bytes), () => "");
	const changedAt = async (path: string): Promise<number> => Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.joinPath(root, path))).then((stat) => stat.mtime, () => 0);

	// What the code says without running it, for a file no test ran: who imports what, the packages, the test files.
	let statics: Promise<Statics> | undefined;

	async function readStatics(): Promise<Statics> {
		statics ??= (async function() {
			const relative = (uris: vscodeApi.Uri[]): string[] => uris.map((uri) => vscode.workspace.asRelativePath(uri, false));
			const textsOf = async (paths: string[]): Promise<Map<string, string>> => new Map(await Promise.all(paths.map(async (path): Promise<[string, string]> => [path, await read(path)])));
			const [code, manifests] = await Promise.all([
				vscode.workspace.findFiles("**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}", EXCLUDED),
				vscode.workspace.findFiles("**/package.json", EXCLUDED)
			]);

			return staticsOf(await textsOf(relative(code)), await textsOf(relative(manifests)), isTestFile);
		})().catch(function(error: unknown) {
			statics = undefined;

			throw error;
		});

		return statics;
	}

	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, "**/{*.js,*.mjs,*.cjs,*.ts,*.mts,*.cts,*.tsx,*.jsx,package.json}"));

	function forget(): void {
		statics = undefined;
	}

	for (const event of [watcher.onDidChange, watcher.onDidCreate, watcher.onDidDelete]) {
		event(forget);
	}

	// (the runs kept, envelopes alone: the whole backlog read for them took 6 s in this repository)
	async function runs(): Promise<RunEnvelope[]> {
		return allRuns(siloPaths(root.path), ["saw"]);
	}

	async function affected(): Promise<Needed> {
		using span = log.span("editor.workbench.tests-needed.affected");

		const changed = (await git.status({ "whole": true })).files.filter((change) => change.status !== "D" && (!change.path.startsWith(".") || CONFIG.test(change.path))).map((change) => change.path);
		const texts = new Map<string, { "head": string; "working": string }>();
		const changes = await Promise.all(changed.map(async function(path): Promise<Change> {
			if (!CODE.test(path) || isTestFile(path)) {
				return { "path": path };
			}

			const both = await git.file(path).catch(() => undefined);

			if (both !== undefined) {
				texts.set(path, both);
			}

			return both === undefined || both.head === "" || both.head === both.working
				? { "path": path }
				: {
						"path": path,
						"lines": changedLines(both.head, both.working)
					};
		}));

		// Each test's reach, by file: the files its latest run reached, and in a changed file the lines, where the spans
		// it reached are in the file now or in its last commit.
		const reachers = await store.tests();
		const byKey = new Map(reachers.map((reacher) => [reacher.key, reacher]));
		const reach: Record<string, Record<string, [number, number][]>> = Object.fromEntries(reachers.map((reacher) => [
			selectedId(reacher),
			Object.fromEntries(reacher.files.map((file): [string, [number, number][]] => [file, []]))
		]));

		for (const [path, both] of texts) {
			for (const text of new Set([both.head, both.working].filter((each) => each !== ""))) {
				for (const placed of await store.placedIn(path, text)) {
					for (const reacher of (placed.evidence.reached?.by ?? []).flatMap((key) => byKey.get(key) ?? [])) {
						(reach[selectedId(reacher)][path] ??= []).push([
							lineOf(text, placed.start),
							lineOf(text, placed.end)
						]);
					}
				}
			}
		}

		const ran = new Set(reachers.flatMap((reacher) => reacher.files));
		const unknown = changes.some(({ path }) => CONFIG.test(path) || (CODE.test(path) && !isTestFile(path) && !ran.has(path)));
		const selected = selectionOf(changes, reach, isTestFile, unknown
			? await readStatics()
			: undefined);
		const bySelected = new Map(reachers.map((reacher) => [
			selectedId(reacher),
			reacher
		]));
		const kept = await runs();
		const tests = await Promise.all([...selected.tests].map(async function([id, reaches]): Promise<NeededTest> {
			const reacher = bySelected.get(id);
			const at = Date.parse(reacher?.at ?? "");
			const outcome = reacher === undefined
				? undefined
				: latestOutcome(kept, keptId(reacher));
			const touched = await Promise.all(reaches.map(changedAt));

			return {
				"id": reacher === undefined
					? id
					: keptId(reacher),
				"file": reacher?.file ?? id.split(" › ")[0],
				...outcome === undefined
					? {}
					: { "outcome": outcome },
				"stale": Number.isNaN(at) || touched.some((time) => time > at),
				"reaches": reaches
			};
		}));

		span.end({ "changed": changed.length, "tests": tests.length, "statics": unknown });

		return {
			"tests": tests.toSorted((one, other) => Number(other.stale) - Number(one.stale) || one.id.localeCompare(other.id)),
			"changed": changed,
			"why": selected.why
		};
	}

	async function run(given: string[] | undefined, { signal, progress }: Pick<ServeContext, "progress" | "signal">): Promise<Ran> {
		using span = log.span("editor.workbench.tests-needed.run");

		const files = given ?? [
			...new Set((await affected()).tests.filter((test) => test.stale).map((test) => test.file))
		];
		const before = await runs();
		const ran: FileRan[] = [];

		for (const [index, file] of files.entries()) {
			let answer: FileAnswer;

			signal.throwIfAborted();
			progress(`${String(index)} of ${String(files.length)} files run${index === 0
				? ""
				: `, ${String(ran.filter(({ exit }) => exit !== 0).length)} failed`}; ${file} is running.`);

			try {
				answer = await rpc.request("run.file", { "path": file, "timeoutMs": RUN_MS }, { "timeoutMs": RUN_MS + 10_000, "signal": signal });
			} catch (error) {
				signal.throwIfAborted();
				answer = {
					"exit": 1,
					"output": [
						failureText(error)
					]
				};
			}

			const tests = (answer.tests ?? []).map(function(test): TestRan {
				const earlier = latestOutcome(before, test.id);

				return {
					...test,
					...earlier === undefined
						? {}
						: { "before": earlier }
				};
			});
			const failed = answer.exit !== undefined && answer.exit !== 0;

			ran.push({
				"file": file,
				...answer.exit === undefined
					? {}
					: { "exit": answer.exit },
				"tests": tests,
				...failed && answer.output !== undefined
					? { "output": answer.output }
					: {},
				...answer.asking === undefined
					? {}
					: { "asking": answer.asking },
				...answer.running === undefined
					? {}
					: { "running": answer.running },
				...answer.stopped === true
					? { "stopped": true }
					: {}
			});

			// (a file stopped from outside stops the whole run, as Ctrl+C stops node --test)
			if (answer.asking !== undefined || answer.running !== undefined || answer.stopped === true) {
				span.end({ "files": ran.length, "left": files.length - index - 1 });

				return {
					"files": ran,
					"left": files.slice(index + 1)
				};
			}
		}

		span.end({ "files": ran.length, "left": 0 });

		return { "files": ran, "left": [] };
	}

	serve(hub, "tests.affected", async () => affected());

	serve(hub, "tests.run", async function(args, context) {
		const { files } = (args ?? {}) as { "files"?: unknown };

		if (files !== undefined && (!Array.isArray(files) || files.some((file) => typeof file !== "string"))) {
			throw new TypeError("tests.run takes { files? }: test files, from the workspace's root; without, the stale ones the change needs.");
		}

		return run(files as string[] | undefined, context);
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A line changed in the middle, one added at the end, and one taken from the start: each side's lines, from 0.
	assert.deepEqual(changedLines("a\nb\nc\n", "a\nB\nc\n"), [
		[1, 1],
		[1, 1]
	]);
	assert.deepEqual(changedLines("a\nb\n", "a\nb\nc\n"), [
		[1, 2],
		[2, 2]
	]);
	assert.deepEqual(changedLines("a\nb\n", "b\n"), [
		[0, 0],
		[0, 0]
	]);
}
