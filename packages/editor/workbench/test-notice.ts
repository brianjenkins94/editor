import type { Hub } from "@brianjenkins94/hub";
import type { Without } from "@brianjenkins94/tsval";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { Ended } from "../run/worker";
import type { NoticedRun, Suspect, Verdict } from "../shared/test-standing";
import type { OwnExtension } from "./extensions";
import type { RunRegistry } from "./running";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { createHub, serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { testId } from "@brianjenkins94/util/silo/evidence";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { allRuns } from "@brianjenkins94/util/silo/runs";
import { policyOf } from "../capabilities/policy";
import { exitOf, workspaceFile } from "../run";
import { runHost } from "../run/host";
import { CONTROL_BYTES, told } from "../run/paused";
import { sharedBuffer } from "../run/session";
import { blobOid } from "../shared/blob-oid";
import { isTestFile } from "../shared/test-selection";
import { suspectsOf } from "../shared/test-standing";
import { readText, startRun } from "./runs";
import { syncVersions } from "./versions";

const WHOLE_MS = 60_000;
// (a run without a statement can go on forever, as a loop without what ends it does: past this many times what the whole
// run took, and never less than this long, it's stopped, and that's noticed)
const SLOWER = 4;
const LEAST_MS = 10_000;
const SAID = 1_000;

// (how many files the most doubtful are, picked to begin with)
const MOST = 5;

// What leaving it out says nothing: a declaration, whose name then can't be read, and what does nothing.
const NOTHING = /^(?:;|debugger\b|(?:export\s+)?(?:const|let|var|using|await\s+using)\s|export\s+default\b)/u;

// A test, how many statements it ran that could be left out, how many were before it noticed one, and which that was
// (`<path>:<line>`). Or why it couldn't be tried.
interface Noticing { "id": string; "statements": number; "tried": number; "noticed"?: string; "unchecked"?: string }

// What each of a file's tests notices broken, and those that notice nothing they run left out: drop candidates. Or why
// the file couldn't be tried, and the last its run said.
interface Noticed { "file": string; "runs": number; "tests": Noticing[]; "drop": string[]; "unchecked"?: string; "said"?: string; "stopped"?: true }

type Trial = (without?: Without) => Promise<Ended | undefined>;

const keyOf = (statement: Without): string => `${statement.file}:${String(statement.line + 1)}:${String(statement.character + 1)}`;

function textAt(source: string[], [startLine, startCharacter]: [number, number]): string {
	return source[startLine].slice(startCharacter);
}

// How each test came out: a test file's, or a module's inline tests as the one they are.
function outcomesOf(file: string, ended: Ended | undefined): Map<string, boolean> {
	return new Map(ended?.tests === undefined
		? [
				[
					testId(file, []),
					exitOf(ended) === 0
				]
			]
		: ended.tests.map((test) => [
				testId(file, test.titles),
				test.outcome !== "fail"
			]));
}

// The statements each test ran that can be left out, by test: a test file's tests', in the code under `scope` that isn't
// a test, and a module's inline tests', in the module itself. The code beyond is its own tests' to notice.
function statementsOf(root: string, file: string, scope: string, ended: Ended): Map<string, Map<string, Without>> {
	const found = new Map([
		...outcomesOf(file, ended).keys()
	].map((id) => [
		id,
		new Map<string, Without>()
	]));

	for (const [path, { source, statements }] of Object.entries(ended.covered)) {
		const own = path.slice(root.length + 1);
		const mine = ended.tests === undefined
			? own === file
			: own !== file && !isTestFile(own) && !path.includes("/node_modules/") && path.startsWith(`${root}/${scope}`);

		if (!mine) {
			continue;
		}

		const lines = source.split("\n");
		const inline = statements.find(({ start }) => textAt(lines, start).startsWith("if (isEntry(import.meta))"));

		for (const { start, end, count } of statements) {
			const tested = inline !== undefined && start[0] >= inline.start[0] && end[0] <= inline.end[0];

			if (count === 0 || tested || NOTHING.test(textAt(lines, start))) {
				continue;
			}

			const statement = { "file": path, "line": start[0], "character": start[1] };

			for (const test of ended.tests ?? [
				{
					"titles": [],
					"ran": {
						[path]: [start[0]]
					}
				}
			]) {
				if (test.ran?.[path]?.includes(start[0]) === true) {
					found.get(testId(file, test.titles)).set(keyOf(statement), statement);
				}
			}
		}
	}

	return found;
}

// Each statement left out in turn, the one most of the tests still in question ran first, until each has noticed one or
// has none left. A test that noticed one isn't tried again: that's enough to say it earns its place.
async function noticing(root: string, file: string, scope: string, trial: Trial, stopped: () => boolean): Promise<Noticed> {
	const whole = await trial();
	const answer: Noticed = {
		"file": file,
		"runs": 1,
		"tests": [],
		"drop": []
	};

	if (stopped()) {
		return { ...answer, "stopped": true };
	}

	// (one that threw as it loaded, or whose tests never came)
	if (whole === undefined || "error" in whole || whole.tests?.length === 0 || (whole.tests === undefined && exitOf(whole) !== 0)) {
		return {
			...answer,
			"unchecked": whole === undefined
				? "It didn't end."
				: `It doesn't pass on its own, able to write only to its temporary folder and to start or fetch nothing: ${whole.error ?? (whole.tests?.length === 0
					? "no test ran"
					: `exit ${String(exitOf(whole))}`)}`
		};
	}

	if (whole.tests === undefined && whole.covered[`${root}/${file}`]?.source.includes("isEntry(import.meta)") !== true) {
		return { ...answer, "unchecked": "It has no tests." };
	}

	const left = statementsOf(root, file, scope, whole);
	const passed = outcomesOf(file, whole);

	answer.tests = [...left].map(([id, statements]): Noticing => ({
		"id": id,
		"statements": statements.size,
		"tried": 0,
		...passed.get(id) !== true
			? { "unchecked": "It doesn't pass on its own, able to write only to its temporary folder and to start or fetch nothing." }
			: statements.size === 0
				? { "unchecked": "It ran none of its package's code that can be left out: only what the editor's interpreter runs can be." }
				: {}
	}));

	for (;;) {
		const open = answer.tests.filter((test) => test.unchecked === undefined && test.noticed === undefined && left.get(test.id).size > 0);
		const counts = new Map<string, number>();

		for (const test of open) {
			for (const key of left.get(test.id).keys()) {
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
		}

		const [next] = [...counts].toSorted(([, one], [, other]) => other - one);

		if (next === undefined) {
			break;
		}

		const [key] = next;
		const trying = open.filter((test) => left.get(test.id).has(key));
		const outcomes = outcomesOf(file, await trial(left.get(trying[0].id).get(key)));

		if (stopped()) {
			answer.stopped = true;

			break;
		}

		answer.runs += 1;

		for (const test of trying) {
			test.tried += 1;
			left.get(test.id).delete(key);

			// (a test that's gone, as its file no longer loads, noticed)
			if (outcomes.get(test.id) !== true) {
				test.noticed = key.slice(root.length + 1).replace(/:\d+$/u, "");
			}
		}
	}

	answer.drop = answer.tests.filter((test) => test.noticed === undefined && test.tried > 0 && test.tried === test.statements).map((test) => test.id);

	return answer;
}

function saidOf(noticed: Noticed): string {
	if (noticed.unchecked !== undefined) {
		return `${noticed.file} can't be checked. ${noticed.unchecked}`;
	}

	const unchecked = noticed.tests.filter((test) => test.unchecked !== undefined).length;

	return [
		...noticed.stopped === true
			? ["Stopped."]
			: [],
		`${String(noticed.tests.filter((test) => test.noticed !== undefined).length)} of ${String(noticed.tests.length)} tests noticed code left out.`,
		...noticed.drop.length > 0
			? [`${String(noticed.drop.length)} noticed nothing: in Problems, for you to decide.`]
			: [],
		...unchecked > 0
			? [`${String(unchecked)} couldn't be tried.`]
			: []
	].join(" ");
}

function saidOfAll(found: Noticed[]): string {
	const unchecked = found.filter((each) => each.unchecked !== undefined);

	return [
		saidOf({
			"file": "",
			"runs": 0,
			"tests": found.flatMap((each) => each.tests),
			"drop": found.flatMap((each) => each.drop)
		}),
		...unchecked.length > 0
			? [`Couldn't check ${unchecked.map((each) => each.file).join(", ")}.`]
			: []
	].join(" ");
}

export const testNoticeExtension: OwnExtension = {
	"name": "test-notice",
	"contributes": {
		"commands": [
			{
				"command": "editor.tests.notice",
				"title": "What This File's Tests Notice Broken",
				"category": "Tests"
			},
			{
				"command": "editor.tests.suspects",
				"title": "Check Tests That Never Failed",
				"category": "Tests"
			}
		]
	}
};

export function installTestNotice(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, runs: RunRegistry, bablr: Bablr, hub: Hub, parent: Logger): void {
	const problems = vscode.languages.createDiagnosticCollection("tests-notice");

	vscode.workspace.onDidChangeTextDocument(function({ document, contentChanges }) {
		if (contentChanges.length > 0) {
			problems.delete(document.uri);
		}
	});

	// One run that's only tried: it isn't kept, shows nothing, and is linked to a hub of its own, so what it does without
	// a statement reaches nothing of the editor's. What it came to, or undefined if it was stopped or took too long.
	async function tried(uri: vscodeApi.Uri, root: string, without: Without | undefined, ms: number, stopped: Promise<void>, hear: (text: string) => void): Promise<Ended | undefined> {
		const host = await runHost(sharedBuffer(buffer), () => undefined);
		const { "promise": ended, resolve, reject } = Promise.withResolvers<Ended | undefined>();
		const alone = createHub({ "id": "trial" });
		const timer = setTimeout(function() {
			resolve(undefined);
		}, ms);
		let hubHeard: ((message: unknown) => void) | undefined;

		void stopped.then(function() {
			resolve(undefined);
		});

		const hosted = host.start({
			"path": uri.path,
			"cwd": root,
			"breakpoints": { "files": {} },
			"control": told(new Int32Array(CONTROL_BYTES / Int32Array.BYTES_PER_ELEMENT)),
			"policy": policyOf(root),
			"trial": { "without": without }
		}, function(message) {
			if ("failed" in message) {
				reject(new Error(message.failed));
			} else if ("hub" in message.said) {
				hubHeard?.(message.said.hub);
			} else if ("log" in message.said) {
				hear(message.said.log + "\n");
			} else if ("write" in message.said) {
				hear(message.said.write);
			} else if ("ran" in message.said) {
				resolve(message.said);
			}
		});
		const unlink = alone.link({
			"send": function(message) {
				hosted.say({ "hub": message });
			},
			"listen": function(hears) {
				hubHeard = hears;

				return function() {
					hubHeard = undefined;
				};
			}
		});

		void syncVersions(vscode).finally(function() {
			hosted.say({ "synced": true });
		});

		try {
			return await ended;
		} finally {
			clearTimeout(timer);
			hosted.stop();
			unlink();
		}
	}

	// (the folder of the package.json nearest a file, "" for the workspace's own)
	async function packageOf(root: string, file: string): Promise<string> {
		for (let at = file.lastIndexOf("/"); at !== -1; at = file.lastIndexOf("/", at - 1)) {
			const folder = file.slice(0, at + 1);

			if (await fs.stat(`${root}/${folder}package.json`).then(() => true, () => false)) {
				return folder;
			}
		}

		return "";
	}

	async function mark(uri: vscodeApi.Uri, noticed: Noticed): Promise<void> {
		const lines = (await fs.readFile(uri.path)).split("\n");

		problems.set(uri, noticed.tests.filter((test) => noticed.drop.includes(test.id)).map(function(test) {
			const title = test.id.slice(noticed.file.length + 1).split(" › ").at(-1);
			const line = Math.max(0, lines.findIndex((each) => (title === ""
				? each.startsWith("if (isEntry(import.meta))")
				: ["\"", "'", "`"].some((quote) => each.includes(quote + title + quote)))));
			const problem = new vscode.Diagnostic(new vscode.Range(line, 0, line, lines[line].length), `This test noticed none of the ${String(test.tried)} statements it runs left out, each in turn: a drop candidate, for you to decide.`, vscode.DiagnosticSeverity.Information);

			problem.source = "tests";

			return problem;
		}));
	}

	async function notice(uri: vscodeApi.Uri, cancelled?: vscodeApi.CancellationToken): Promise<Noticed> {
		using span = parent.span("editor.workbench.test-notice.check", { "path": uri.path });
		const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.path ?? "/workspace";
		const file = uri.path.slice(root.length + 1);
		const { "promise": stopped, "resolve": stop } = Promise.withResolvers<void>();
		let stopping = false;
		let limit = WHOLE_MS;
		let output = "";

		function end(): void {
			stopping = true;
			stop();
		}

		cancelled?.onCancellationRequested(end);

		// (kept as a run of its own, with its verdicts, so a test it settled isn't doubted again: the runs it tries aren't)
		const keeping = startRun(root, { "title": `What ${file}'s tests notice`, "entry": `notice:${file}`, "runtime": "tsval" }, bablr, parent);
		const run = runs.start({
			"title": `What ${file}'s tests notice`,
			"kind": "task",
			"cwd": root,
			"origin": { "other": "Tests" },
			"entry": uri.path,
			"runtime": "tsval"
		}, end);

		try {
			const noticed = await noticing(root, file, await packageOf(root, file), async function(without) {
				const began = performance.now();
				const ended = await tried(uri, root, without, limit, stopped, function(text) {
					output += text;
				});

				if (without === undefined) {
					limit = Math.max(LEAST_MS, (performance.now() - began) * SLOWER);
				}

				return ended;
			}, () => stopping);

			if (noticed.unchecked !== undefined && output !== "") {
				noticed.said = output.slice(-SAID);
			}

			await mark(uri, noticed);

			const verdicts: Verdict[] = noticed.unchecked === undefined
				? noticed.tests.map(({ id, "tried": count, "noticed": by, unchecked }) => ({
						"id": id,
						"tried": count,
						...by === undefined
							? {}
							: { "noticed": by },
						...unchecked === undefined
							? {}
							: { "unchecked": unchecked }
					}))
				: [
						{
							"id": testId(file, []),
							"tried": 0,
							"unchecked": noticed.unchecked
						}
					];

			if (!stopping) {
				await keeping.keep({ "exit": 0, "noticed": verdicts });
			}

			run.end(0, stopping);
			span.end({ "runs": noticed.runs, "tests": noticed.tests.length, "drop": noticed.drop.length });

			return noticed;
		} catch (error) {
			run.end(1);

			throw error;
		}
	}

	// What the runs kept say is worth checking, by the versions the workspace's files are at.
	async function doubted(root: string): Promise<{ "suspects": Suspect[]; "drop": string[] }> {
		const kept: NoticedRun[] = await allRuns(siloPaths(root), ["saw"]);
		const files = new Set(kept.flatMap((run) => [
			...run.tests ?? [],
			...run.noticed ?? []
		].map(({ id }) => id.slice(0, id.indexOf("#")))));
		const present = [...files].filter((file) => fs.existsSync(`${root}/${file}`));

		return suspectsOf(kept, new Map(await Promise.all(present.map(async (file): Promise<[string, string]> => [file, await blobOid(readText(`${root}/${file}`))]))));
	}

	serve(hub, "tests.suspects", async () => doubted(vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace"));

	serve(hub, "tests.notice", async function(args) {
		const { file } = (args ?? {}) as { "file"?: unknown };

		if (typeof file !== "string" || file === "") {
			throw new TypeError("tests.notice takes { file }: a test file, or a module with inline tests, from the workspace's root.");
		}

		return notice(await workspaceFile(vscode, file));
	});

	vscode.commands.registerCommand("editor.tests.suspects", async function() {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace";
		const { suspects, drop } = await doubted(root);

		const picked = await vscode.window.showQuickPick([
			...drop.map((id) => ({
				"label": id,
				"description": "noticed nothing: for you to decide",
				"file": id.slice(0, id.indexOf("#"))
			})),
			...suspects.map(({ file, tests, "runs": green, versions, unchecked }, index) => ({
				"label": file,
				"description": `${String(tests.length)} never failed, in up to ${String(green)} runs over ${String(versions)} versions of their code`,
				"detail": unchecked,
				"file": file,
				"picked": index < MOST && unchecked === undefined
			}))
		], { "canPickMany": true, "placeHolder": "Tests that never failed, the most doubtful first: check what they'd notice broken" });

		if (picked === undefined || picked.length === 0) {
			return;
		}

		try {
			const said = await vscode.window.withProgress({
				"location": vscode.ProgressLocation.Notification,
				"title": "What tests that never failed notice broken",
				"cancellable": true
			}, async function(progress, cancelled) {
				const found: Noticed[] = [];

				for (const file of new Set(picked.map((each) => each.file))) {
					if (cancelled.isCancellationRequested) {
						break;
					}

					progress.report({ "message": file });
					found.push(await notice(await workspaceFile(vscode, file), cancelled));
				}

				return found.length === 1
					? saidOf(found[0])
					: saidOfAll(found);
			});

			void vscode.window.showInformationMessage(said);
		} catch (error) {
			void vscode.window.showErrorMessage(failureText(error));
		}
	});

	vscode.commands.registerCommand("editor.tests.notice", async function() {
		const document = vscode.window.activeTextEditor?.document;

		if (document?.uri.scheme !== "file") {
			void vscode.window.showErrorMessage("Open a test file, or a module with inline tests, first.");

			return;
		}

		await document.save();

		try {
			const noticed = await vscode.window.withProgress({
				"location": vscode.ProgressLocation.Notification,
				"title": `What ${vscode.workspace.asRelativePath(document.uri, false)}'s tests notice broken`,
				"cancellable": true
			}, async (_progress, cancelled) => notice(document.uri, cancelled));

			void vscode.window.showInformationMessage(saidOf(noticed));
		} catch (error) {
			void vscode.window.showErrorMessage(failureText(error));
		}
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const root = "/workspace";
	const source = "export function add(one, other) {\n\tlog(one);\n\treturn one + other;\n}\n";
	const covered: Ended["covered"] = {
		"/workspace/math/add.ts": {
			"source": source,
			"statements": [
				{
					"start": [1, 1],
					"end": [1, 10],
					"count": 2
				},
				{
					"start": [2, 1],
					"end": [2, 20],
					"count": 2
				}
			]
		},
		"/workspace/other/far.ts": {
			"source": "far();",
			"statements": [
				{
					"start": [0, 0],
					"end": [0, 6],
					"count": 1
				}
			]
		}
	};
	const ran = {
		"/workspace/math/add.ts": [1, 2],
		"/workspace/other/far.ts": [0]
	};

	// (a run of three tests, each passing or not)
	function ended(sums: boolean, writes: boolean): Ended {
		return {
			"covered": covered,
			"tests": [
				{
					"titles": ["sums"],
					"outcome": sums ? "pass" : "fail",
					"ms": 1,
					"ran": ran
				},
				{
					"titles": ["asserts nothing"],
					"outcome": "pass",
					"ms": 1,
					"ran": ran
				},
				{
					"titles": ["writes"],
					"outcome": writes ? "pass" : "fail",
					"ms": 1,
					"ran": ran
				}
			]
		} as unknown as Ended;
	}

	// A test that notices the return gone earns its place, one that asserts nothing notices neither statement, so it's a
	// drop candidate, and one that fails with nothing left out isn't judged. Another package's code is never left out.
	const without: (number | undefined)[] = [];
	const noticed = await noticing(root, "math/add.test.ts", "math/", async function(each) {
		without.push(each?.line);

		return ended(each?.line !== 2, false);
	}, () => false);

	assert.deepEqual(without, [undefined, 1, 2]);
	assert.deepEqual(noticed.drop, ["math/add.test.ts#asserts nothing"]);
	assert.equal(noticed.tests[0].noticed, "math/add.ts:3");
	assert.notEqual(noticed.tests[2].unchecked, undefined);

	// A module's inline tests are one test, of the module outside them. A run that never ends is noticed.
	const inline = {
		"covered": {
			"/workspace/one.ts": {
				"source": "work();\nif (isEntry(import.meta)) {\n\tcheck();\n}",
				"statements": [
					{
						"start": [0, 0],
						"end": [0, 7],
						"count": 1
					},
					{
						"start": [1, 0],
						"end": [3, 1],
						"count": 1
					},
					{
						"start": [2, 1],
						"end": [2, 9],
						"count": 1
					}
				]
			}
		}
	} as unknown as Ended;

	assert.deepEqual((await noticing(root, "one.ts", "", async (each) => (each === undefined
		? inline
		: undefined), () => false)).tests, [
		{
			"id": "one.ts#",
			"statements": 1,
			"tried": 1,
			"noticed": "one.ts:1"
		}
	]);
}
