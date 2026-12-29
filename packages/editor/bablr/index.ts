import type { ChangeVerdict } from "@brianjenkins94/editor-api/git";
import type { SpanRef } from "@brianjenkins94/editor-api/spans";
import type { Hub, RpcClient } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Lends } from "../shared/lent";
import type { OwnExtension } from "../workbench/extensions";
import { watchWorker } from "@brianjenkins94/editor-api/failures";
import { createRpcClient, portTransport, serve } from "@brianjenkins94/hub";
import { createPool, roomFor } from "@brianjenkins94/pool";
import { blobOid } from "../shared/blob-oid";
import { BABLR } from "../shared/lent";
import { blobText, status } from "../workbench/git/git-engine";
import { does, under } from "../workbench/programs/doing";

const DIR = "/workspace";

const CODE_FILES = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;
const MOST_OTHERS = 50;

const MOST_WHY = 300;

// (each a whole parser, held in memory, so no more than four, however much room the machine has: the pool decides how
// many of those run at once, D-40)
const MOST_WORKERS = Math.min(4, roomFor());

interface Parse { "parsed": boolean; "why"?: string }

export interface Bablr {
	// (`own`: the file is what was run, not only what that ran)
	"refer": (source: string, file: string, ranges: { "start": number; "end": number }[], own?: boolean) => Promise<{ "refs"?: (SpanRef | null)[]; "unparsable"?: string }>;
}

// Its workers, for an editor opened in this one's page too (shared/lent.ts).
export type LendingBablr = Bablr & { "lends": Lends };

function sourceBytes(args: unknown): number {
	const { source, contents, chain } = (args ?? {}) as { "source"?: unknown; "contents"?: unknown; "chain"?: unknown };
	const texts: unknown[] = [source, contents, chain].flat();

	return texts.reduce((total: number, text) => total + (typeof text === "string"
		? text.length
		: 0), 0);
}

interface Checked {
	"path": string;
	"files": number;
	"parsed": number;
	"lines": number;
	"parsedLines": number;
	"ms": number;
	"cancelled"?: true;
	"unparsable": { "file": string; "lines": number; "why": string }[];
}

export const bablrExtension: OwnExtension = {
	"name": "bablr",
	"contributes": {
		"commands": [
			{
				"command": "editor.bablr.check",
				"title": "Check Which Files Parse…",
				"category": "BABLR"
			}
		]
	}
};

// What a worker answered, and how many work at once.
interface Answered { "answer": unknown; "limit": number }

type Parsers = (name: string, args: unknown, signal: AbortSignal | undefined, wanted: () => number) => Promise<Answered>;

interface Lent { "name": string; "args": unknown; "wanted": number }

// (how much it's wanted is said once, as it's asked)
const parsersOver = (rpc: RpcClient): Parsers => async (name, args, signal, wanted) => rpc.request(BABLR, { "name": name, "args": args, "wanted": wanted() } satisfies Lent, { "timeoutMs": Infinity, "signal": signal }) as Promise<Answered>;

function createParsers(hub: Hub, log: Logger): Parsers {
	// A first keep of a run parses each file it ran, so they're parsed side by side, as many at once as the machine
	// takes (F-78).
	const pool = createPool({ "spawn": spawn, "most": MOST_WORKERS });

	// A worker of the pool's, asked by its number (worker.ts serves bablr.<number>.<name>).
	function spawn(number: number) {
		const spawned = new Worker(new URL("./worker.ts", import.meta.url), {
			"type": "module",
			"name": String(number)
		});
		const dead = new AbortController();
		const rpc = createRpcClient(hub);
		const unlink = hub.link(portTransport(spawned));
		const one = {
			"number": number,
			"request": async <T>(name: string, args: unknown, signal?: AbortSignal): Promise<T> => rpc.request(`bablr.${String(number)}.${name}`, args, {
				"timeoutMs": Infinity,
				"waitForResponderMs": 60_000,
				"signal": signal === undefined
					? dead.signal
					: AbortSignal.any([signal, dead.signal])
			}) as Promise<T>
		};

		// (a worker that failed is retired, unlinked and stopped, and the next ask starts another in its place)
		watchWorker(spawned, "bablr-worker", (message) => {
			dead.abort(new Error("BABLR's worker failed: " + message));
			pool.retire(one);
			unlink();
			spawned.terminate();
		});

		return one;
	}

	return async (name, args, signal, wanted) => ({
		"answer": await pool.run(name, async (one, did) => log.span("editor.bablr.ask", {
			"op": name,
			"worker": one.number,
			"bytes": sourceBytes(args),
			"limit": pool.limit()
		}, async () => {
			signal?.throwIfAborted();

			const { parsed, ...answer } = await one.request<{ "parsed": { "bytes": number; "spans": number } }>(name, args, signal);

			// (by its spans: the same bytes can take three times as long to parse; and one mostly kept is no measure of a parse)
			did(parsed.bytes * 2 >= sourceBytes(args)
				? parsed.spans
				: 0);

			return answer;
		}), wanted),
		"limit": pool.limit()
	});
}

// (`borrowed`: the page's own editor's, for one opened in it)
export function installBablr(vscode: typeof vscodeApi, hub: Hub, borrowed: Promise<RpcClient | undefined>, log: Logger): LendingBablr {
	const diagnostics = vscode.languages.createDiagnosticCollection("BABLR");

	const warn = (uri: vscodeApi.Uri, why: string): void => {
		const warning = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), `BABLR can't parse this file, so nothing can be attached to its code (notes, runtime evidence): ${why.slice(0, MOST_WHY)}`, vscode.DiagnosticSeverity.Warning);

		warning.source = "BABLR";
		diagnostics.set(uri, [warning]);
	};

	vscode.workspace.createFileSystemWatcher("**/*", true, true, false).onDidDelete((uri) => {
		const under: vscodeApi.Uri[] = [];

		diagnostics.forEach((each) => {
			if (each.path === uri.path || each.path.startsWith(`${uri.path}/`)) {
				under.push(each);
			}
		});

		for (const each of under) {
			diagnostics.delete(each);
		}
	});

	const parsers = borrowed.then((rpc) => (rpc === undefined
		? createParsers(hub, log)
		: parsersOver(rpc)));
	let limit = 1;

	// (all its workers' jobs are one thing under way)
	let asked = 0;

	async function counted<T>(job: () => Promise<T>): Promise<T> {
		const say = (by: number): void => {
			asked += by;
			does("bablr", asked === 0
				? undefined
				: {
						"title": "Reading code",
						"state": "running",
						"says": `${String(asked)} to go, ${String(Math.min(asked, limit))} at once`
					});
		};

		say(1);

		try {
			return await job();
		} finally {
			say(-1);
		}
	}

	// (what someone's waiting to see goes before what a run left to be placed, or the spans its trace is kept by)
	const ask = async <T>(name: string, args: unknown, signal?: AbortSignal, wanted = () => 3): Promise<T> => counted(async () => {
		const answered = await (await parsers)(name, args, signal, wanted);

		limit = answered.limit;

		return answered.answer as T;
	});

	const parsing = async (text: string, signal?: AbortSignal): Promise<Parse> => {
		const { why } = await ask<{ "why"?: string }>("parse", { "source": text }, signal);

		return why === undefined
			? { "parsed": true }
			: { "parsed": false, "why": why };
	};

	const parse = async (uri: vscodeApi.Uri, text: string, signal?: AbortSignal): Promise<Parse> => {
		const answer = await parsing(text, signal);

		if (answer.parsed) {
			diagnostics.delete(uri);
		} else {
			warn(uri, answer.why ?? "BABLR can't parse it");
		}

		return answer;
	};

	const check = async (path: string, exclude: string | undefined, signal: AbortSignal, progress?: (done: number, of: number) => void): Promise<Checked> => log.span("editor.bablr.check", { "path": path }, async (span) => {
		const base = vscode.Uri.file(path === "" || path === "."
			? DIR
			: `${DIR}/${path.replace(/^\/+|\/+$/gu, "")}`);
		const files = (await vscode.workspace.findFiles(new vscode.RelativePattern(base, CODE_FILES), exclude === undefined
			? "**/node_modules/**"
			: `{**/node_modules/**,${exclude}}`)).toSorted((one, other) => one.path.localeCompare(other.path));
		const checked: Checked = {
			"path": path,
			"files": files.length,
			"parsed": 0,
			"lines": 0,
			"parsedLines": 0,
			"ms": 0,
			"unparsable": []
		};
		const begun = performance.now();

		for (const [at, uri] of files.entries()) {
			if (signal.aborted) {
				checked.cancelled = true;

				break;
			}

			progress?.(at, files.length);

			const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
			const lines = text.split("\n").length;
			const answer = await parse(uri, text, signal).catch((error: unknown) => {
				if (signal.aborted) {
					return undefined;
				}

				throw error;
			});

			if (answer === undefined) {
				checked.cancelled = true;

				break;
			}

			checked.lines += lines;

			if (answer.parsed) {
				checked.parsed += 1;
				checked.parsedLines += lines;
			} else {
				checked.unparsable.push({
					"file": vscode.workspace.asRelativePath(uri, false),
					"lines": lines,
					"why": (answer.why ?? "").slice(0, MOST_WHY)
				});
			}
		}

		checked.ms = Math.round(performance.now() - begun);
		span.end({
			"count": checked.files,
			"parsed": checked.parsed,
			"lines": checked.lines,
			"parsedLines": checked.parsedLines
		});

		return checked;
	});

	vscode.workspace.onDidSaveTextDocument((document) => {
		if (diagnostics.has(document.uri)) {
			void parse(document.uri, document.getText()).catch(() => undefined);
		}
	});

	vscode.commands.registerCommand("editor.bablr.check", async () => {
		const path = await vscode.window.showInputBox({ "title": "BABLR: Check Which Files Parse", "prompt": "The folder, from the workspace's root (empty: all of it)", "placeHolder": "packages/editor" });

		if (path === undefined) {
			return;
		}

		const checked = await under("Checking which files BABLR parses", async (far, signal) => check(path.trim(), undefined, signal, far), { "stops": true });
		const percent = checked.lines === 0
			? 100
			: Math.round((checked.parsedLines / checked.lines) * 100);
		const said = `BABLR parses ${String(checked.parsed)} of ${String(checked.files)} files${checked.path === ""
			? ""
			: " in " + checked.path} — ${String(percent)}% of their ${String(checked.lines)} lines${checked.cancelled === true
			? " (cancelled)"
			: ""}.`;

		if (checked.unparsable.length === 0) {
			void vscode.window.showInformationMessage(said);
		} else if (await vscode.window.showWarningMessage(said + " The rest are in Problems.", "Show Problems") !== undefined) {
			await vscode.commands.executeCommand("workbench.actions.view.problems");
		}
	});

	const told = (file: string, why: string | undefined): void => {
		const uri = vscode.Uri.file(`${DIR}/${file}`);

		if (why === undefined) {
			diagnostics.delete(uri);
		} else {
			warn(uri, why);
		}
	};

	const answering = async (file: string | undefined, name: string, args: unknown, take: (answer: Record<string, unknown[]>) => unknown, wanted?: () => number): Promise<unknown> => {
		const answer = await ask<Record<string, unknown[]> & { "unparsable"?: string }>(name, args, undefined, wanted);

		if (file !== undefined) {
			told(file, answer.unparsable);
		}

		return answer.unparsable === undefined
			? {
					"value": take(answer)
				}
			: { "unparsable": answer.unparsable };
	};

	const changedFiles = async (file: string): Promise<Record<string, string>> => {
		const { staged, unstaged } = await status();
		const paths = new Set([
			...staged,
			...unstaged
		].filter((change) => change.status !== "D" && change.path !== file && CODE_FILE.test(change.path)).map((change) => change.path));
		const others = [...paths].slice(0, MOST_OTHERS).map((path) => ({ "path": path }));
		const texts = await Promise.all(others.map(async ({ path }): Promise<[string, string]> => [
			path,
			new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.file(`${DIR}/${path}`)))
		]));

		return Object.fromEntries(texts);
	};

	vscode.commands.registerCommand("editor.annotations.spans", async (source: string) => answering(undefined, "spans", { "source": source }, ({ spans }) => spans, () => 1));
	vscode.commands.registerCommand("editor.annotations.refer", async (source: string, file: string, ranges: unknown[]) => answering(file, "refer", { "source": source, "file": file, "ranges": ranges }, ({ refs }) => refs.map((ref) => ref ?? undefined)));
	vscode.commands.registerCommand("editor.annotations.resolve", async (source: string, file: string, refs: SpanRef[], options: { "observed"?: boolean; "types"?: unknown; "texts"?: string[] } = {}) => log.span("editor.bablr.resolve", { "path": file, "count": refs.length }, async (span) => {
		const current = await blobOid(source);
		// (an observed span's version, from git, so the worker carries its place to this text: D-10)
		const versions = [
			...new Set(refs.flatMap((ref) => (ref.placed === undefined || ref.placed.version === current
				? []
				: [ref.placed.version])))
		];
		const asked = {
			"source": source,
			"file": file,
			"refs": refs,
			"observed": options.observed === true,
			"types": options.types ?? {},
			"texts": options.texts ?? [],
			"baselines": Object.fromEntries((await Promise.all(versions.map(async (version) => [version, await blobText(version)] as const))).filter(([, text]) => text !== undefined))
		};
		const first = await answering(file, "resolve", asked, ({ resolutions }) => resolutions) as { "value"?: { "status": string }[] };
		const lost = options.observed === true || first.value === undefined
			? []
			: refs.flatMap((ref, index) => (first.value?.[index]?.status === "attached"
					? []
					: [
							{ "ref": ref, "index": index }
						]));

		span.end({ "lost": lost.length });

		if (lost.length === 0) {
			return first;
		}

		const blobs = [
			...new Set(lost.flatMap(({ ref }) => (ref.baseline === undefined
				? []
				: [ref.baseline.blob])))
		];
		const baselines = Object.fromEntries((await Promise.all(blobs.map(async (blob) => [blob, await blobText(blob)] as const))).filter(([, text]) => text !== undefined));
		const others = await changedFiles(file).catch(() => ({}));

		if (Object.keys(baselines).length === 0 && Object.keys(others).length === 0 && asked.texts.length === 0) {
			return first;
		}

		const again = await ask<{ "resolutions"?: { "status": string }[] }>("resolve", {
			...asked,
			"refs": lost.map(({ ref }) => ref),
			"baselines": baselines,
			"others": others
		});

		for (const [at, { index }] of lost.entries()) {
			if (again.resolutions?.[at] !== undefined && first.value !== undefined) {
				first.value[index] = again.resolutions[at];
			}
		}

		return first;
	}));

	const verdicts = new Map<string, ChangeVerdict | "unparsable">();
	const classify = async (before: string, after: string): Promise<ChangeVerdict | "unparsable"> => {
		if (before === after) {
			return { "verdict": "cosmetic", "changedNodeIds": [], "changedLines": [] };
		}

		const [one, other] = await Promise.all([before, after].map(async (text) => crypto.subtle.digest("SHA-1", new TextEncoder().encode(text))));
		const key = [one, other].map((digest) => [
			...new Uint8Array(digest)
		].map((byte) => byte.toString(16).padStart(2, "0")).join("")).join(":");
		const known = verdicts.get(key);

		if (known !== undefined) {
			return known;
		}

		const answer = await ask<ChangeVerdict | { "verdict": "unparsable" }>("verdict", {
			"contents": [before, after]
		});
		const verdict = answer.verdict === "unparsable"
			? "unparsable"
			: answer;

		if (verdicts.size > 200) {
			verdicts.clear();
		}

		verdicts.set(key, verdict);

		return verdict;
	};

	serve(hub, "annotations.classify", async (args) => {
		const { before, after } = (args ?? {}) as { "before"?: unknown; "after"?: unknown };

		if (typeof before !== "string" || typeof after !== "string") {
			throw new TypeError("annotations.classify: the two texts");
		}

		return log.span("editor.bablr.classify", { "bytes": before.length + after.length }, async (span) => {
			const verdict = await classify(before, after);

			span.end({
				"op": verdict === "unparsable"
					? verdict
					: verdict.verdict
			});

			return verdict === "unparsable"
				? { "unparsable": "BABLR can't parse one of the two texts" }
				: { "value": verdict };
		});
	});

	serve(hub, "bablr.check", async (args, { signal }) => {
		const { path, exclude } = (args ?? {}) as { "path"?: unknown; "exclude"?: unknown };

		if (typeof path !== "string" || (exclude !== undefined && typeof exclude !== "string")) {
			throw new TypeError("bablr.check takes { path, exclude? }: a folder from the workspace's root, and a glob to leave out");
		}

		return check(path, exclude as string | undefined, signal);
	});

	return {
		"lends": async function(asked, gone, signal) {
			const { name, args, wanted } = asked as Lent;

			return (await parsers)(name, args, AbortSignal.any([signal, gone]), () => wanted);
		},
		"refer": async (source, file, ranges, own = false) => ask("refer", { "source": source, "file": file, "ranges": ranges }, undefined, function() {
			if (vscode.window.visibleTextEditors.some((editor) => editor.document.uri.path === `${DIR}/${file}`)) {
				return 2;
			}

			return own
				? 1
				: 0;
		})
	};
}
