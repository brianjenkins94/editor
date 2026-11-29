/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { TestStanding } from "@brianjenkins94/util/silo/outcomes";
import type { Claim, TaskState } from "@brianjenkins94/util/silo/tasks";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import type { TaskAnswer, TaskRow } from "./work-tasks";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { registerCustomView, ViewContainerLocation } from "@brianjenkins94/monaco-vscode-api/main";
import { ledgerPath, tasksDir } from "@brianjenkins94/util/silo/layout";
import { parseLedger } from "@brianjenkins94/util/silo/ledger";
import { CLAIMS, taskSummary } from "@brianjenkins94/util/silo/tasks";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { workTasksViewStyles } from "theme/styles/work-tasks-view";
import { runTestFiles } from "./features-view";
import { newTaskText, taskAnswer, taskIdOf, taskRows, testFileOf, testTitleOf, withClaim } from "./work-tasks";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/divider";
import "theme/components/dropdown";
import "theme/components/dropdown-item";
import "theme/components/spinner";

const ROOT = "/workspace";

const UNCLAIM = "none";

const STATE_VARIANT: Record<TaskState, "brand" | "neutral" | "warning" | "success"> = {
	"doing": "brand",
	"ready": "neutral",
	"blocked": "warning",
	"done": "success",
	"held": "neutral",
	"dropped": "neutral"
};

const STATE_TITLE: Record<TaskState, string> = {
	"doing": "Claimed as being done.",
	"ready": "Nothing it waits on is unfinished, and nobody has claimed it.",
	"blocked": "A task it waits on isn't done.",
	"done": "Every test its criteria name passed in its latest run.",
	"held": "Claimed as held: not now.",
	"dropped": "Claimed as dropped: not to be done."
};

const VERDICT_VARIANT: Record<string, "success" | "danger" | "warning" | "neutral"> = { "pass": "success", "fail": "danger", "flaky": "warning" };

interface Model { "rows": TaskRow[]; "features": string[]; "read": boolean }

interface Actions {
	"open": (id: string) => void;
	"openTest": (test: string) => void;
	"claim": (id: string, claim: Claim | undefined) => void;
	"run": (id: string, files: string[]) => void;
}

function Task({ row, running, actions }: { "row": TaskRow; "running": boolean; "actions": Actions }): JSX.Element {
	const { id, task, status, unreadable } = row;

	if (task === undefined || status === undefined) {
		return (
			<div class="wa-cluster wa-gap-xs" data-task={id}>
				<wa-badge variant="danger">unreadable</wa-badge>

				<a href="#" onClick={(event) => { event.preventDefault(); actions.open(id); }}>{`${id}.json`}</a>

				<span class="wa-caption-s">{unreadable}</span>
			</div>
		);
	}

	const files = [
		...new Set(status.criteria.flatMap((criterion) => criterion.tests.map((test) => testFileOf(test.id))))
	];

	return (
		<div class="wa-stack wa-gap-2xs" data-task={id}>
			<div class="wa-cluster wa-gap-xs">
				<wa-badge
					variant={STATE_VARIANT[status.state]}
					appearance={status.state === "held" || status.state === "dropped"
						? "outlined"
						: "accent"}
					title={STATE_TITLE[status.state]}
				>
					{status.state}
				</wa-badge>

				<a href="#" title={`${tasksDir()}/${id}.json`} onClick={(event) => { event.preventDefault(); actions.open(id); }}>{task.title}</a>

				{task.feature === undefined
					? null
					: <span class="wa-caption-s" title="The feature it serves.">{task.feature}</span>}

				<wa-dropdown
					size="small"
					onwa-select={(event: CustomEvent<{ "item": { "value": string } }>) => {
						const { value } = event.detail.item;

						actions.claim(id, value === UNCLAIM
							? undefined
							: value as Claim);
					}}
				>
					<wa-button slot="trigger" size="small" appearance="plain" with-caret aria-label={`Claim ${id}`}>{task.claim ?? "Claim"}</wa-button>

					{CLAIMS.map((claim) => <wa-dropdown-item key={claim} value={claim}>{claim}</wa-dropdown-item>)}

					{task.claim === undefined
						? null
						: <wa-dropdown-item value={UNCLAIM}>No claim</wa-dropdown-item>}
				</wa-dropdown>

				{files.length === 0
					? null
					: running
						? <wa-spinner />
						: <wa-button size="small" appearance="plain" aria-label={`Run ${id}'s tests`} onClick={() => { actions.run(id, files); }}>Run its tests</wa-button>}
			</div>

			{task.why === undefined
				? null
				: <div class="wa-caption-s">{task.why}</div>}

			{status.waitingOn.length === 0
				? null
				: <div class="wa-caption-s">{`Waits on ${status.waitingOn.join(", ")}`}</div>}

			{status.criteria.length === 0
				? <div class="wa-caption-s">No criteria yet: it's done when tests its criteria name pass.</div>
				: null}

			{status.criteria.map((criterion) => (
				<div key={criterion.says} class="wa-cluster wa-gap-2xs wa-caption-s">
					<wa-badge variant={criterion.met ? "success" : "neutral"} appearance="outlined">
						{criterion.met
							? "met"
							: criterion.tests.length === 0
								? "names no tests"
								: "not yet"}
					</wa-badge>

					<span>{criterion.says}</span>

					{criterion.tests.map((test) => (
						<wa-badge key={test.id} variant={VERDICT_VARIANT[test.verdict] ?? "neutral"} appearance="outlined" title={`${test.id}: ${test.verdict}`} onClick={() => { actions.openTest(test.id); }}>
							{`${testTitleOf(test.id)}: ${test.verdict}`}
						</wa-badge>
					))}
				</div>
			))}
		</div>
	);
}

export function installWorkTasksView(vscode: typeof vscodeApi, hub: Hub, log: Logger): void {
	const rpc = createRpcClient(hub);
	const folder = vscode.Uri.file(`${ROOT}/${tasksDir()}`);
	const uriOf = (id: string): vscodeApi.Uri => vscode.Uri.joinPath(folder, `${id}.json`);
	const approved: string[] = [];
	const running = new Set<string>();
	let texts = new Map<string, string>();
	let standings: TestStanding[] = [];
	let model: Model = { "rows": [], "features": [], "read": false };
	const redraws = new Set<() => void>();
	const redraw = (): void => {
		model = {
			...model,
			"rows": taskRows(texts, standings)
		};

		for (const each of redraws) {
			each();
		}
	};

	const textOf = async (uri: vscodeApi.Uri): Promise<string | undefined> => Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => new TextDecoder().decode(bytes), () => undefined);
	const today = (): string => new Date().toISOString().slice(0, 10);

	const read = async (): Promise<void> => log.span("editor.workbench.work-tasks-view.read", {
		"path": tasksDir()
	}, async (span) => {
		const names = await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).then((entries) => entries.filter(([name, type]) => type === vscode.FileType.File && name.endsWith(".json")).map(([name]) => name), () => []);

		texts = new Map(await Promise.all(names.map(async (name): Promise<[string, string]> => [
			name.slice(0, -".json".length),
			await textOf(vscode.Uri.joinPath(folder, name)) ?? ""
		])));
		model = {
			...model,
			"features": Object.entries(parseLedger(await textOf(vscode.Uri.file(`${ROOT}/${ledgerPath()}`)))).filter(([, entry]) => entry.status === "active" || entry.status === "experiment").map(([name]) => name).toSorted((one, other) => one.localeCompare(other)),
			"read": true
		};
		redraw();
		span.end({ "count": texts.size });
	});

	let asked = 0;
	const readRuns = async (): Promise<void> => log.span("editor.workbench.work-tasks-view.standings", {}, async (span) => {
		asked += 1;

		const asking = asked;
		const answer = await rpc.request("tests.standings", {}, { "timeoutMs": 60_000, "waitForResponderMs": 60_000 }).catch(() => ({ "standings": [], "runs": 0 })) as { "standings": TestStanding[]; "runs": number };

		if (asking === asked) {
			standings = answer.standings;
			redraw();
		}

		span.end({ "count": answer.standings.length, "runs": answer.runs });
	});

	const claimTask = async (id: string, claim: Claim | undefined): Promise<TaskAnswer["tasks"][number] | undefined> => log.span("editor.workbench.work-tasks-view.claim", { "path": `${tasksDir()}/${id}.json`, "op": claim ?? UNCLAIM }, async () => {
		await read();

		const text = texts.get(id);

		if (text === undefined) {
			throw new Error(`no task ${id}: ${[...texts.keys()].join(", ") || "there are none"}`);
		}

		await vscode.workspace.fs.writeFile(uriOf(id), new TextEncoder().encode(withClaim(text, claim, today())));
		await read();

		return taskAnswer(model.rows).tasks.find((task) => task.id === id);
	});

	const createTask = async (title: string, feature: string | undefined): Promise<{ "id": string; "path": string }> => log.span("editor.workbench.work-tasks-view.new", {}, async (span) => {
		await read();

		if (title.trim() === "") {
			throw new Error("a task needs a title");
		}

		if (feature !== undefined && !model.features.includes(feature)) {
			throw new Error(`no active feature ${JSON.stringify(feature)} in ${ledgerPath()}`);
		}

		const id = taskIdOf(title.trim(), new Set(texts.keys()));
		const path = `${tasksDir()}/${id}.json`;

		await vscode.workspace.fs.writeFile(uriOf(id), new TextEncoder().encode(newTaskText(title.trim(), feature, today())));
		await read();
		span.end({ "path": path });

		return { "id": id, "path": path };
	});

	serve(hub, "silo.tasks.list", async (args) => {
		const { state } = (args ?? {}) as { "state"?: TaskState };

		await read();
		await readRuns();

		return taskAnswer(model.rows, state);
	});
	serve(hub, "silo.tasks.claim", async (args) => {
		const { id, claim } = args as { "id": string; "claim"?: Claim | typeof UNCLAIM };

		return claimTask(id, claim === UNCLAIM ? undefined : claim);
	});
	serve(hub, "silo.tasks.new", async (args) => {
		const { title, feature } = args as { "title": string; "feature"?: string };

		return createTask(title, feature);
	});

	const actions: Actions = {
		"open": (id) => {
			void vscode.window.showTextDocument(uriOf(id));
		},
		"openTest": (test) => {
			void (async () => {
				const document = await vscode.workspace.openTextDocument(vscode.Uri.file(`${ROOT}/${testFileOf(test)}`));
				const title = testTitleOf(test).split(" › ").at(-1) ?? "";
				const at = document.getText().indexOf(title);
				const position = document.positionAt(Math.max(at, 0));

				await vscode.window.showTextDocument(document, {
					"selection": new vscode.Range(position, position)
				});
			})().catch(() => undefined);
		},
		"claim": (id, claim) => {
			void claimTask(id, claim).catch((error: unknown) => {
				void vscode.window.showErrorMessage(`Couldn't claim ${id}: ${error instanceof Error
					? error.message
					: String(error)}`);
			});
		},
		"run": (id, files) => {
			running.add(id);
			redraw();
			void log.span("editor.workbench.work-tasks-view.run", { "caller": id, "count": files.length }, async () => runTestFiles(vscode, rpc, files, approved)).finally(() => {
				running.delete(id);
				redraw();
				void readRuns();
			});
		}
	};

	function View(): JSX.Element {
		const [, drawn] = useState(0);

		useEffect(() => {
			const again = (): void => { drawn((count) => count + 1); };

			redraws.add(again);
			again();

			return () => { redraws.delete(again); };
		}, []);

		const tasks = model.rows.filter((row) => row.status !== undefined);
		const summary = taskSummary(new Map(tasks.map((row) => [row.id, row.status])));

		return (
			<div class="wt wa-stack wa-gap-s">
				<div class="wa-cluster wa-gap-s">
					<span>{model.read ? summary : "Reading the tasks…"}</span>

					<wa-button size="small" appearance="outlined" onClick={() => { void vscode.commands.executeCommand("editor.tasks.new"); }}>New Task…</wa-button>
				</div>

				{model.read && model.rows.length === 0
					? <div class="wa-caption-s">{`No tasks yet: each is a file under ${tasksDir()}/, and done when the tests its criteria name pass.`}</div>
					: null}

				{model.rows.flatMap((row, index) => [
					...index === 0
						? []
						: [<wa-divider key={`${row.id} divider`} />],
					<Task key={row.id} row={row} running={running.has(row.id)} actions={actions} />
				])}
			</div>
		);
	}

	registerCustomView({
		"id": "editor.tasks",
		"name": "Tasks",
		"location": ViewContainerLocation.Panel,
		"renderBody": (container: HTMLElement) => {
			workTasksViewStyles();
			render(<View />, container);

			return {
				"dispose": () => { render(null, container); }
			};
		}
	});

	vscode.commands.registerCommand("editor.tasks.show", async () => {
		await vscode.commands.executeCommand("editor.tasks.focus");
		await read();
		await readRuns();
	});

	vscode.commands.registerCommand("editor.tasks.new", async () => {
		const title = await vscode.window.showInputBox({ "title": "New Task", "prompt": "What the work is" });

		if (title === undefined || title.trim() === "") {
			return;
		}

		await read();

		const NONE = "No feature";
		const feature = await vscode.window.showQuickPick([NONE, ...model.features], { "title": "The feature it serves", "placeHolder": "A feature from the ledger" });

		if (feature === undefined) {
			return;
		}

		const { id } = await createTask(title, feature === NONE
			? undefined
			: feature);

		await vscode.window.showTextDocument(uriOf(id));
	});

	hub.subscribe("runs.recorded", () => {
		void readRuns();
	});

	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(ROOT), `{${tasksDir()}/*.json,${ledgerPath()}}`));

	for (const event of [watcher.onDidChange, watcher.onDidCreate, watcher.onDidDelete]) {
		event(() => {
			void read();
		});
	}

	void read().then(readRuns);
}
