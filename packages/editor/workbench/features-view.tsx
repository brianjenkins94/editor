/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import type { Backlog, BacklogReader } from "./backlog";
import { testsOf } from "@brianjenkins94/backlog";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { createRpcClient } from "@brianjenkins94/hub";
import { registerCustomView, ViewContainerLocation } from "@brianjenkins94/monaco-vscode-api/main";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { openRecord, StateBadge, whyOf } from "./backlog";
import "theme/components/button";
import "theme/components/input";
import "theme/components/spinner";

const RUN_MS = 600_000;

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

interface Props { "reader": BacklogReader; "running": ReadonlySet<string>; "onRun": (row: Row) => void; "onOpen": (id: string) => void }

function Features({ reader, running, onRun, onOpen }: Props): JSX.Element {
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

// Backlog: Show Features (F-68): each feature's state, what it's under and needs, and its tests, which its Run runs as
// Run File does, one file after another.
export function installFeaturesView(vscode: typeof vscodeApi, hub: Hub, reader: BacklogReader, log: Logger): void {
	const rpc = createRpcClient(hub);
	const running = new Set<string>();
	const redraws = new Set<() => void>();

	async function run(row: Row): Promise<void> {
		using span = log.span("editor.workbench.features-view.run", { "feature": row.id, "count": row.files.length });

		running.add(row.id);

		for (const redraw of redraws) {
			redraw();
		}

		try {
			for (const file of row.files) {
				await rpc.request("run.file", { "path": file, "timeoutMs": RUN_MS }, { "timeoutMs": RUN_MS + 10_000 }).catch(function(error: unknown) {
					span.warn("a test file's run failed", {
						"file": file,
						"error": failureText(error)
					});
				});
			}
		} finally {
			running.delete(row.id);
			await reader.read();

			for (const redraw of redraws) {
				redraw();
			}

			// (Run File shows each file's output in the panel, over this view: it comes back with what the runs made of the states)
			await vscode.commands.executeCommand("editor.features.focus");
		}
	}

	function View(): JSX.Element {
		const [, drawn] = useState(0);

		useEffect(function() {
			function again(): void {
				drawn((count) => count + 1);
			}

			redraws.add(again);

			return () => redraws.delete(again);
		}, []);

		return (
			<Features
				reader={reader}
				running={running}
				onRun={(row) => { void run(row); }}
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
		await reader.read();
	});
}
