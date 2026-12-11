/** @jsxImportSource preact */
import type { Logger } from "@brianjenkins94/util/logger";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import type { Backlog, BacklogReader } from "./backlog";
import type { OwnExtension } from "./extensions";
import type { Needed, Ran, TestsNeeded } from "./tests-needed";
import { testsOf } from "@brianjenkins94/backlog";
import { registerCustomView, ViewContainerLocation } from "@brianjenkins94/monaco-vscode-api/main";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { openRecord, StateBadge, whyOf } from "./backlog";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/input";
import "theme/components/spinner";

const SETTLE_MS = 1000;

// A test's id is its file, then `#`, then its title (empty for a module's inline tests).
function fileOfTest(id: string): string {
	return id.slice(0, id.includes("#")
		? id.indexOf("#")
		: id.length);
}

function counted(count: number, what: string): string {
	return `${String(count)} ${what}${count === 1
		? ""
		: "s"}`;
}

const numberOf = (id: string): number => Number(id.slice(id.indexOf("-") + 1));

interface Row { "id": string; "title": string; "why": string; "parent"?: string; "needs": string[]; "tests": string[]; "files": string[] }

function rowsOf(backlog: Backlog): Row[] {
	const { model } = backlog;

	if (model === undefined) {
		return [];
	}

	return Object.entries(model.features).toSorted(([one], [other]) => numberOf(one) - numberOf(other)).map(function([id, feature]) {
		const tests = testsOf(model, id);

		return {
			"id": id,
			"title": feature.title,
			"why": whyOf(feature.why),
			...feature["parent"] === undefined
				? {}
				: { "parent": feature["parent"] },
			"needs": feature["needs"] ?? [],
			"tests": tests,
			"files": [
				...new Set(tests.map(fileOfTest))
			]
		};
	});
}

const OUTCOME_VARIANT: Record<string, "success" | "danger" | "neutral"> = { "pass": "success", "fail": "danger" };

function Outcome({ outcome, before }: { "outcome"?: string; "before"?: string }): JSX.Element {
	return (
		<wa-badge
			variant={OUTCOME_VARIANT[outcome ?? ""] ?? "neutral"}
			appearance="outlined"
			title={before === undefined
				? "Its latest run's outcome."
				: `Its run before: ${before}.`}
		>
			{before === undefined || before === outcome
				? outcome ?? "not run"
				: `${outcome ?? "not run"}, was ${before}`}
		</wa-badge>
	);
}

function RanSaid({ ran }: { "ran": Ran }): JSX.Element {
	const tests = ran.files.flatMap((file) => file.tests);
	const passed = tests.filter((test) => test.outcome === "pass").length;
	const failed = tests.filter((test) => test.outcome === "fail");
	const asking = ran.files.find((file) => file.asking !== undefined || file.running !== undefined);

	return (
		<div class="wa-stack wa-gap-3xs wa-caption-s" data-ran="">
			<div>{`Ran ${counted(ran.files.length, "file")}: ${String(passed)} passed, ${String(failed.length)} failed.`}</div>

			{failed.map((test) => (
				<div key={test.id} class="wa-cluster wa-gap-2xs">
					<Outcome outcome={test.outcome} before={test.before} />

					<span>{test.id}</span>
				</div>
			))}

			{ran.files.filter((file) => file.exit !== undefined && file.exit !== 0 && file.tests.every((test) => test.outcome !== "fail")).map((file) => <div key={file.file} title={(file.output ?? []).join("\n")}>{`${file.file} exited ${String(file.exit)} with no test failing.`}</div>)}

			{asking === undefined
				? null
				: (
						<div>
							{`${asking.file} ${asking.asking === undefined
								? "is still running"
								: "stopped asking, in the Margin"}: ${counted(ran.left.length, "file")} not run.`}
						</div>
					)}
		</div>
	);
}

interface NeedsProps { "needed": Needed | undefined; "ran": Ran | undefined; "running": boolean; "onRun": () => void }

function Needs({ needed, ran, running, onRun }: NeedsProps): JSX.Element {
	if (needed === undefined) {
		return <div class="wa-caption-s">Reading what the change needs…</div>;
	}

	const stale = needed.tests.filter((test) => test.stale);

	return (
		<div class="wa-stack wa-gap-2xs" data-needed="">
			<div class="wa-cluster wa-gap-xs">
				<span title="The tests whose latest run ran a line changed since the last commit, or whose file changed.">
					{needed.changed.length === 0
						? "Nothing's changed since the last commit."
						: `This change needs ${counted(needed.tests.length, "test")}${stale.length === 0
							? ""
							: `, ${String(stale.length)} not run on it yet`}.`}
				</span>

				{stale.length === 0 || running
					? null
					: <wa-button size="small" appearance="plain" aria-label="Run the tests the change needs" onClick={onRun}>Run them</wa-button>}

				{running
					? <wa-spinner />
					: null}
			</div>

			{needed.why.map((each) => (
				<div key={each.path} class="wa-caption-s" data-changed={each.path}>
					{`${each.path}: ${each.why}${each.by === undefined
						? ""
						: `, by ${each.by}`}, ${counted(each.tests, "test")}`}
				</div>
			))}

			{needed.tests.map((test) => (
				<div key={test.id} class="wa-cluster wa-gap-2xs wa-caption-s" data-test={test.id} title={`Changed code it ran: ${test.reaches.join(", ")}`}>
					<Outcome outcome={test.outcome} />

					{test.stale
						? <wa-badge variant="warning" appearance="outlined" title="Code it ran has changed since its latest run.">stale</wa-badge>
						: null}

					<span>{test.id}</span>
				</div>
			))}

			{ran === undefined
				? null
				: <RanSaid ran={ran} />}
		</div>
	);
}

interface Props { "reader": BacklogReader; "running": ReadonlySet<string>; "onRun": (row: Row) => void; "onOpen": (id: string) => void; "needs": JSX.Element }

function Features({ reader, running, onRun, onOpen, needs }: Props): JSX.Element {
	const [backlog, setBacklog] = useState(reader.current());
	const [filter, setFilter] = useState("");

	useEffect(function() {
		const unlisten = reader.listen(setBacklog);

		void reader.read();

		return unlisten;
	}, [reader]);

	if (backlog === undefined) {
		return <div class="wa-caption-s">Reading the records…</div>;
	}

	if (backlog.failed !== undefined) {
		return <div class="wa-caption-s">{`The records couldn't be read: ${backlog.failed}`}</div>;
	}

	const rows = rowsOf(backlog);
	const wanted = filter.trim().toLowerCase();
	const shown = rows.filter((row) => wanted === "" || [
		row.id,
		row.title,
		row.why,
		...row.files
	].some((text) => text.toLowerCase().includes(wanted)));

	return (
		<div class="wa-stack wa-gap-xs">
			{needs}

			<div class="wa-cluster wa-gap-s">
				<wa-input size="small" placeholder="Filter features" aria-label="Filter features" value={filter} onInput={(event: Event) => { setFilter((event.currentTarget as HTMLInputElement).value); }} />

				<span class="wa-caption-s">{`${String(shown.length)} of ${String(rows.length)} features`}</span>
			</div>

			{shown.map((row) => (
				<div key={row.id} class="wa-cluster wa-gap-xs" data-feature={row.id} title={row.why}>
					<StateBadge state={backlog.report.features[row.id].state} />

					<a
						href="#"
						onClick={function(event) {
							event.preventDefault();
							onOpen(row.id);
						}}
					>
						{row.id}
					</a>

					<span>{row.title}</span>

					{row.parent === undefined
						? null
						: <span class="wa-caption-s">{`under ${row.parent}`}</span>}

					{row.needs.length === 0
						? null
						: <span class="wa-caption-s">{`needs ${row.needs.join(", ")}`}</span>}

					<span class="wa-caption-s" title={row.tests.join("\n")}>
						{row.tests.length === 0
							? "no tests"
							: `${counted(row.tests.length, "test")} in ${counted(row.files.length, "file")}`}
					</span>

					{row.files.length === 0 || running.has(row.id)
						? null
						: <wa-button size="small" appearance="plain" aria-label={`Run ${row.id}'s tests`} onClick={() => { onRun(row); }}>Run</wa-button>}

					{running.has(row.id)
						? <wa-spinner />
						: null}
				</div>
			))}
		</div>
	);
}

export const featuresViewExtension: OwnExtension = {
	"name": "features-view",
	"contributes": {
		"commands": [
			{
				"command": "editor.features.show",
				"title": "Show Features",
				"category": "Backlog"
			}
		]
	}
};

// Backlog: Show Features (F-68): what the change since the last commit needs (F-70), then each feature's state, what it's
// under and needs, and its tests. A Run runs its tests as Run File does, one file after another.
export function installFeaturesView(vscode: typeof vscodeApi, reader: BacklogReader, tests: TestsNeeded, log: Logger): void {
	const running = new Set<string>();
	const redraws = new Set<() => void>();
	let needed: Needed | undefined;
	let ran: Ran | undefined;

	function redrawAll(): void {
		for (const redraw of redraws) {
			redraw();
		}
	}

	async function readNeeded(): Promise<void> {
		try {
			needed = await tests.affected();
		} catch (error) {
			log.warn("what the change needs couldn't be read", {
				"error": String(error)
			});
		}

		redrawAll();
	}

	// The change's own Run is the feature's under the name "(the change)".
	async function run(key: string, files?: string[]): Promise<void> {
		using span = log.span("editor.workbench.features-view.run", { "for": key, "count": files?.length ?? -1 });

		running.add(key);
		redrawAll();

		try {
			ran = await tests.run(files);
		} catch (error) {
			span.warn("the tests' run failed", {
				"error": String(error)
			});
		} finally {
			running.delete(key);
			await reader.read();
			await readNeeded();

			// (Run File shows each file's output in the panel, over this view: it comes back with what the runs made of the states)
			await vscode.commands.executeCommand("editor.features.focus");
		}
	}

	let settling: ReturnType<typeof setTimeout> | undefined;

	vscode.workspace.onDidSaveTextDocument(function() {
		if (needed !== undefined) {
			clearTimeout(settling);
			settling = setTimeout(function() {
				void readNeeded();
			}, SETTLE_MS);
		}
	});

	function View(): JSX.Element {
		const [, drawn] = useState(0);

		useEffect(function() {
			function again(): void {
				drawn((count) => count + 1);
			}

			redraws.add(again);

			if (needed === undefined) {
				void readNeeded();
			}

			return () => redraws.delete(again);
		}, []);

		return (
			<Features
				reader={reader}
				running={running}
				needs={<Needs needed={needed} ran={ran} running={running.has("(the change)")} onRun={() => { void run("(the change)"); }} />}
				onRun={(row) => { void run(row.id, row.files); }}
				onOpen={(id) => {
					const backlog = reader.current();

					if (backlog !== undefined) {
						void openRecord(vscode, backlog, id);
					}
				}}
			/>
		);
	}

	registerCustomView({
		"id": "editor.features",
		"name": "Features",
		"location": ViewContainerLocation.Panel,
		"renderBody": function(container: HTMLElement) {
			render(<View />, container);

			return {
				"dispose": () => { render(null, container); }
			};
		}
	});

	vscode.commands.registerCommand("editor.features.show", async function() {
		await vscode.commands.executeCommand("editor.features.focus");
		await Promise.all([
			reader.read(),
			readNeeded()
		]);
	});
}
