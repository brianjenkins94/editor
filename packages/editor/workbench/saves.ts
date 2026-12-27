import type { PaneContent, PaneItem } from "@brianjenkins94/editor-api/pane";
import type { Hub } from "@brianjenkins94/hub";
import type { Answer, Jobs, Question, Step } from "@brianjenkins94/util/jobs";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "./extensions";
import type { RunRegistry } from "./running";
import type { Part, Unneeded } from "./unneeded";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import { createRpcClient } from "@brianjenkins94/hub";
import * as fs from "@brianjenkins94/util/fs";
import { createJobs } from "@brianjenkins94/util/jobs";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { allRuns } from "@brianjenkins94/util/silo/runs";
import { trialRunner } from "../run/trial";
import { blobOid } from "../shared/blob-oid";
import { CODE, isTestFile } from "../shared/test-selection";
import { askAgent } from "./agent-ask";
import { does } from "./doing";
import { KeptAnswers } from "./jobs";
import { readText, runsWritten } from "./runs";
import { leftAs, unneeded } from "./unneeded";

const VIEW = "saves";

// (how long after a save its job starts, so typing on puts it off)
const PAUSE = 2_000;

// (what a save's run says it came from)
const ORIGIN = "Save";

// (what the person left in, by what it is)
const LEFT = "editor.saves.left";

const left = (): string[] => JSON.parse(localStorage.getItem(LEFT) ?? "[]") as string[];

export const savesExtension: OwnExtension = {
	"name": "saves",
	"contributes": {
		"paneViews": [
			{ "id": VIEW, "into": "margin" }
		]
	} as OwnExtension["contributes"]
};

function countOf(count: number, noun: string): string {
	return `${String(count)} ${noun}${count === 1
		? ""
		: "s"}`;
}

// A part's lines whole, where nothing else is on them, or only what it's written in.
function rangeOf(vscode: typeof vscodeApi, document: vscodeApi.TextDocument, { start, end }: Part): vscodeApi.Range {
	const first = document.lineAt(start[0]);
	const last = document.lineAt(end[0]);

	return first.firstNonWhitespaceCharacterIndex === start[1] && last.text.slice(end[1]).trim() === ""
		? new vscode.Range(first.range.start, last.rangeIncludingLineBreak.end)
		: new vscode.Range(start[0], start[1], end[0], end[1]);
}

const linesOf = (parts: Part[]): string => `line${parts.length === 1
	? ""
	: "s"} ${parts.map(({ start }) => start[0] + 1).toSorted((one, other) => one - other).join(", ")}`;

const UNNEEDED = "unneeded";

// (where it is and not what it says: the agent reads the file, as it is by then)
function questionOf(file: string, { parts, tests }: Unneeded): Question {
	const [first, ...rest] = parts;
	const which = rest.length === 0
		? "the statement"
		: `the statement, and ${linesOf(rest)} with it,`;

	return {
		"text": `${file}:${String(first.start[0] + 1)}: ${which} can be taken out and no test notices (${countOf(tests, "test")} tried). Is that because nothing needs it, or because no test checks what it's for? Your answer is shown beside it, for the person to decide: change nothing for it.`,
		"choices": [UNNEEDED, "untested"]
	};
}

function answerText({ answer, why }: Answer): string {
	const says = answer === UNNEEDED
		? "Your agent says it's unneeded"
		: "Your agent says it's needed, and untested";

	return why === undefined
		? `${says}.`
		: `${says}: ${why.replaceAll(/\s+/gu, " ").replaceAll(/[\\`*_{}[\]()#!~<>|&]/gu, "\\$&")}`;
}

function itemOf(uri: string, index: number, { parts, tests, untried }: Unneeded, judged: Answer | undefined): PaneItem {
	const [first, ...rest] = parts;

	return {
		"id": `saves:${String(index)}`,
		"at": {
			"lines": [first.start[0], first.end[0]]
		},
		"content": {
			"markdown": [
				rest.length === 0
					? `No test notices this gone, so it's unneeded, or untested. ${countOf(tests, "test")} tried.`
					: `No test notices this gone, nor ${linesOf(rest)} with it, so they're unneeded, or untested. ${countOf(tests, "test")} tried.`,
				...untried.length === 0
					? []
					: [`Not tried: ${untried.join(", ")}.`],
				...judged === undefined
					? []
					: [answerText(judged)]
			].join(" ")
		},
		"actions": [
			{
				"title": "Take out",
				"command": "editor.saves.take",
				"arguments": [uri, index],
				"tooltip": "Delete it. Undo puts it back"
			},
			{
				"title": "Leave",
				"command": "editor.saves.leave",
				"arguments": [uri, index],
				"tooltip": "Not suggested again until the code it's in changes"
			}
		],
		"tone": "info"
	};
}

// What a save sets off (F-227): the tests that reach the file are tried without each of its statements they ran, and what
// none of them notices gone is a suggestion in the Margin, for the person to take or leave, with what their agent makes of it.
export function installSaves(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, runs: RunRegistry, hub: Hub, parent: Logger): void {
	const rpc = createRpcClient(hub);
	const tried = trialRunner(vscode, buffer);
	const suggested = new Map<string, Unneeded[]>();
	const underway = new Map<string, { "stop": () => void }>();
	const work = new Map<string, (step: Step["run"]) => Promise<void>>();
	const asking = new Map<Unneeded, AbortController>();
	const judged = new Map<Unneeded, Answer>();
	// (by what was asked about, so what's found again as the file is saved isn't asked again)
	const answers = new Map<string, Answer>();
	let jobs: Jobs<{ "save": (input: { "id": string }, step: Step) => Promise<void> }> | undefined;

	async function ask(uri: vscodeApi.Uri, each: Unneeded, lines: string[], signal: AbortSignal): Promise<void> {
		const about = await blobOid(each.parts.map((part) => leftAs(lines, part)).join("\n"));

		try {
			const answer = answers.get(about) ?? await askAgent(hub, rpc, questionOf(vscode.workspace.asRelativePath(uri, false), each), signal);

			signal.throwIfAborted();
			answers.set(about, answer);
			judged.set(each, answer);
			void refreshPane(vscode.commands, VIEW, uri.toString());
		} catch (error) {
			if (!signal.aborted) {
				parent.error("an agent couldn't be asked", { "error": failureText(error) });
			}
		}
	}

	function suggest(uri: vscodeApi.Uri, found: Unneeded[]): void {
		for (const each of suggested.get(uri.toString()) ?? []) {
			if (!found.includes(each)) {
				asking.get(each)?.abort();
				asking.delete(each);
				judged.delete(each);
			}
		}

		const lines = documentOf(uri.toString())?.getText().split("\n");

		for (const each of found) {
			if (!asking.has(each) && lines !== undefined) {
				const over = new AbortController();

				asking.set(each, over);
				void ask(uri, each, lines, over.signal);
			}
		}

		if (found.length > 0 || suggested.has(uri.toString())) {
			if (found.length > 0) {
				suggested.set(uri.toString(), found);
			} else {
				suggested.delete(uri.toString());
			}

			void refreshPane(vscode.commands, VIEW, uri.toString());
			does(`saves:${uri.path}`, found.length === 0
				? undefined
				: {
						"title": `${vscode.workspace.asRelativePath(uri, false)}: ${countOf(found.length, "suggestion")}`,
						"state": "yours",
						"says": "take out or leave, in the Margin",
						"opens": { "path": uri.path, "line": found[0].parts[0].start[0] }
					});
		}
	}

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

		underway.set(uri.toString(), { "stop": () => { waiting.abort(); } });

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

		jobs ??= createJobs({
			"save": async ({ id }, step) => work.get(id)(step.run)
		}, { "storage": new KeptAnswers() }, parent);
		run.update({ "waits": "another save's job" });
		work.set(run.id, async function(step) {
			run.update({ "waits": undefined });
			found = await unneeded(uri.path, source, tests, step, async function(test, without, ms, signal) {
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

				return tried(vscode.Uri.joinPath(folder.uri, test), root, without, ms, stopped.promise, () => undefined);
			}, async (asked) => left().includes(await blobOid(asked)), (done, of) => {
				run.update({ "done": done, "of": of });
			});
		});

		const job = jobs.start("save", { "id": run.id });

		handle.stop = () => { void job.stop(); };
		underway.set(uri.toString(), { "stop": handle.stop });

		try {
			const ended = await job.done;

			run.end(0, !ended);
			span.end({
				"tests": tests.length,
				"trials": trials,
				"found": found.length,
				"stopped": !ended
			});

			if (ended && document.getText() === source) {
				suggest(uri, found);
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

	const documentOf = (uri: string): vscodeApi.TextDocument | undefined => vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri);

	vscode.commands.registerCommand(`${VIEW}.paneView`, function(uri: string): PaneContent | undefined {
		const found = suggested.get(uri);

		return found === undefined
			? undefined
			: {
					"items": found.map((each, index) => itemOf(uri, index, each, judged.get(each)))
				};
	});
	vscode.commands.registerCommand("editor.saves.take", async function(uri: string, index: number) {
		const document = documentOf(uri);
		const edit = new vscode.WorkspaceEdit();

		for (const part of suggested.get(uri)[index].parts) {
			edit.delete(document.uri, rangeOf(vscode, document, part));
		}

		await vscode.workspace.applyEdit(edit);
	});
	vscode.commands.registerCommand("editor.saves.leave", async function(uri: string, index: number) {
		const found = suggested.get(uri);
		const lines = documentOf(uri).getText().split("\n");
		const asked = await Promise.all(found[index].parts.map(async (part) => blobOid(leftAs(lines, part))));

		localStorage.setItem(LEFT, JSON.stringify([
			...new Set([
				...left(),
				...asked
			])
		]));
		suggest(documentOf(uri).uri, found.filter((_each, at) => at !== index));
	});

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
			suggest(document.uri, []);
		}
	});
}
