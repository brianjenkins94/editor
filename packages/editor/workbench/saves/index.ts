import type { Jobs, Step } from "@brianjenkins94/util/jobs";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { RunRegistry } from "../programs/running";
import type { Kind, Removal, Removals } from "./removals";
import type { Unneeded } from "./unneeded";
import { failureText } from "@brianjenkins94/editor-api/failures";
import * as fs from "@brianjenkins94/util/fs";
import { createJobs } from "@brianjenkins94/util/jobs";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { allRuns } from "@brianjenkins94/util/silo/runs";
import { trialRunner } from "../../run/trial";
import { CODE, isTestFile } from "../../shared/test-selection";
import { readText, runsWritten } from "../runs";
import { KeptAnswers } from "./jobs";
import { countOf, linesOf } from "./removals";
import { unneeded } from "./unneeded";

// (how long after a save its job starts, so typing on puts it off)
const PAUSE = 2_000;

// (what a save's run says it came from)
const ORIGIN = "Save";

const UNTESTED: Kind = {
	"other": "untested",
	"otherSays": "it's needed, and untested",
	"others": (count) => `No test checks ${countOf(count, "place")} here.`,
	"unsaid": (count) => `${countOf(count, "place")} no test notices gone`
};

// (where it is and not what it says: the agent reads the file, as it is by then)
function removalOf(file: string, { parts, tests, untried }: Unneeded): Removal {
	const [first, ...rest] = parts;
	const which = rest.length === 0
		? "the statement"
		: `the statement, and ${linesOf(rest)} with it,`;

	return {
		"parts": parts,
		"kind": UNTESTED,
		"asks": `${file}:${String(first.start[0] + 1)}: ${which} can be taken out and no test notices (${countOf(tests, "test")} tried). Is that because nothing needs it, or because no test checks what it's for?`,
		"says": [
			rest.length === 0
				? `No test notices this gone, so it's unneeded, or untested. ${countOf(tests, "test")} tried.`
				: `No test notices this gone, nor ${linesOf(rest)} with it, so they're unneeded, or untested. ${countOf(tests, "test")} tried.`,
			...untried.length === 0
				? []
				: [`Not tried: ${untried.join(", ")}.`]
		].join(" ")
	};
}

// What a save sets off (F-227): the tests that reach the file are tried without each of its statements they ran. What none
// of them notices gone, and the person's agent says is unneeded, is a suggestion in the Margin, to take or leave; the rest
// is counted, and shown when asked for.
export function installSaves(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, runs: RunRegistry, removals: Removals, parent: Logger): void {
	const tried = trialRunner(vscode, buffer);
	const underway = new Map<string, { "stop": () => void }>();
	const work = new Map<string, (step: Step["run"]) => Promise<void>>();
	let jobs: Jobs<{ "save": (input: { "id": string }, step: Step) => Promise<void> }> | undefined;

	function stop(uri: vscodeApi.Uri): void {
		underway.get(uri.toString())?.stop();
		underway.delete(uri.toString());
	}

	// (a run of the person's own goes first: another save's is in line behind this one, or this one behind it)
	async function idle(signal: AbortSignal): Promise<void> {
		const busy = (): boolean => runs.list().some((run) => run.state === "running" && run.kind === "task" && !("other" in run.origin && run.origin.other === ORIGIN));

		while (busy() && !signal.aborted) {
			const changed = Promise.withResolvers<void>();
			const unhear = runs.onChange(changed.resolve);

			signal.addEventListener("abort", () => {
				changed.resolve();
			}, { "once": true });
			await changed.promise;
			unhear();
		}
	}

	// (by the runs kept: the test files whose runs ran the file, that are still there)
	async function testsOf(root: string, file: string, source: string): Promise<string[]> {
		const reaching = (await allRuns(siloPaths(root), ["saw"])).filter((run) => run.files?.[file] !== undefined).flatMap((run) => run.tests ?? []).map(({ id }) => id.slice(0, id.indexOf("#"))).filter((test) => test !== file && fs.existsSync(`${root}/${test}`));

		return [
			...new Set([
				...reaching,
				...source.includes("isEntry(import.meta)")
					? [file]
					: []
			])
		];
	}

	async function start(document: vscodeApi.TextDocument): Promise<void> {
		const { uri } = document;
		const folder = vscode.workspace.getWorkspaceFolder(uri);
		const source = document.getText();

		if (folder === undefined) {
			return;
		}

		const root = folder.uri.path;
		const file = uri.path.slice(root.length + 1);
		const waiting = new AbortController();

		underway.set(uri.toString(), {
			"stop": () => { waiting.abort(); }
		});

		// (a test still going as its file is saved says what it ran once it's over)
		await idle(waiting.signal);
		await runsWritten();

		const tests = await testsOf(root, file, source);

		if (tests.length === 0 || waiting.signal.aborted || document.isDirty || document.getText() !== source) {
			return;
		}

		using span = parent.span("editor.workbench.saves.start", { "path": uri.path });
		const handle: { "stop"?: () => void } = {};
		const run = runs.start({
			"title": `What ${file} could do without`,
			"kind": "task",
			"cwd": root,
			"origin": { "other": ORIGIN },
			"entry": uri.path,
			"runtime": "tsval"
		}, () => { handle.stop?.(); });
		let trials = 0;
		let found: Unneeded[] = [];
		let untried: string[] = [];

		jobs ??= createJobs({
			"save": async ({ id }, step) => work.get(id)(step.run)
		}, {
			"storage": new KeptAnswers()
		}, parent);
		run.update({ "waits": "another save's job" });
		work.set(run.id, async function(step) {
			run.update({ "waits": undefined });
			({ found, untried } = await unneeded(uri.path, source, tests, step, async function(test, without, longest, signal) {
				// (a spec of the editor's own opens pages, which a trial can't)
				if (/["']@playwright\/test["']/u.test(readText(`${root}/${test}`))) {
					return undefined;
				}

				run.update({ "waits": "what you're running" });
				await idle(signal);
				run.update({ "waits": undefined });
				signal.throwIfAborted();
				trials += 1;

				const stopped = Promise.withResolvers<void>();

				signal.addEventListener("abort", () => {
					stopped.resolve();
				}, { "once": true });

				return tried(vscode.Uri.joinPath(folder.uri, test), root, without, longest, stopped.promise, () => undefined);
			}, async (asked) => removals.left(asked), (done, of) => {
				run.update({ "done": done, "of": of });
			}));
		});

		const job = jobs.start("save", { "id": run.id });

		handle.stop = () => { void job.stop(); };
		underway.set(uri.toString(), { "stop": handle.stop });

		try {
			const ended = await job.done;

			if (untried.length > 0) {
				run.update({ "said": `couldn't try ${untried.join(", ")}` });
			}

			run.end(0, !ended);
			span.end({
				"tests": tests.length,
				"trials": trials,
				"found": found.length,
				"stopped": !ended
			});

			if (ended && document.getText() === source) {
				removals.suggest(uri, found.map((each) => removalOf(file, each)));
			}
		} catch (error) {
			run.end(1);
			span.error("a save's job failed", {
				"error": failureText(error)
			});
		} finally {
			work.delete(run.id);
		}
	}

	const pauses = new Map<string, ReturnType<typeof setTimeout>>();

	vscode.workspace.onDidSaveTextDocument(function(document) {
		if (document.uri.scheme !== "file" || !CODE.test(document.uri.path) || isTestFile(document.uri.path)) {
			return;
		}

		stop(document.uri);
		clearTimeout(pauses.get(document.uri.path));
		pauses.set(document.uri.path, setTimeout(function() {
			void start(document);
		}, PAUSE));
	});
	vscode.workspace.onDidChangeTextDocument(function({ document, contentChanges }) {
		if (contentChanges.length > 0) {
			clearTimeout(pauses.get(document.uri.path));
			stop(document.uri);
		}
	});
}
