/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { TestStanding } from "@brianjenkins94/util/silo/outcomes";
import type { FeatureWork, Work, WorkItem } from "@brianjenkins94/util/silo/work";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { registerCustomView, ViewContainerLocation } from "@brianjenkins94/monaco-vscode-api/main";
import { ledgerPath } from "@brianjenkins94/util/silo/layout";
import { parseLedger } from "@brianjenkins94/util/silo/ledger";
import { workOf } from "@brianjenkins94/util/silo/work";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { workViewStyles } from "theme/styles/work-view";
import { isTestFile } from "../shared/test-selection";
import { runTestFiles } from "./features-view";
import { entryLines, findingsOf, testFileOf, testTitleOf } from "./work";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/divider";
import "theme/components/spinner";

const ROOT = "/workspace";

const SETTLE_MS = 500;

type Variant = "brand" | "neutral" | "warning" | "success" | "danger";

const STATE_VARIANT: Record<string, Variant> = { "under way": "brand", "not started": "neutral", "built": "success" };

const KIND_VARIANT: Record<WorkItem["kind"], Variant> = {
	"failing": "danger",
	"planned": "brand",
	"untested": "warning",
	"finding": "warning"
};

const STATE_TITLE: Record<string, string> = {
	"not started": "Planned, and nothing it names is there yet.",
	"under way": "Planned, and some of what it names is there: its tests not all there and passing yet.",
	"built": "Planned, and each test it names is there and passed in its latest run: the ledger is behind, so make it active."
};

interface Actions {
	"openEntry": (name: string) => void;
	"openTest": (test: string) => void;
	"run": (name: string, tests: string[]) => void;
}

function Item({ item, actions }: { "item": WorkItem; "actions": Actions }): JSX.Element {
	return (
		<div class="wa-cluster wa-gap-2xs wa-caption-s">
			<wa-badge variant={KIND_VARIANT[item.kind]} appearance="outlined">{item.check ?? item.kind}</wa-badge>

			<span title={item.code === undefined
				? undefined
				: `Change the code: ${item.code}\nOr the decision: ${item.decision ?? ""}`}
			>
				{item.says}
			</span>

			{(item.tests ?? []).map((test) => (
				<wa-badge key={test} variant="danger" appearance="outlined" title={test} onClick={() => { actions.openTest(test); }}>{testTitleOf(test)}</wa-badge>
			))}
		</div>
	);
}

function Feature({ feature, running, actions }: { "feature": FeatureWork; "running": boolean; "actions": Actions }): JSX.Element {
	const state = feature.planned ?? feature.status;

	return (
		<div class="wa-stack wa-gap-2xs" data-feature={feature.name}>
			<div class="wa-cluster wa-gap-xs">
				<wa-badge
					variant={STATE_VARIANT[state] ?? "neutral"}
					appearance={feature.planned === undefined
						? "outlined"
						: "accent"}
					title={STATE_TITLE[state] ?? `${feature.status}: ${feature.why}`}
				>
					{state}
				</wa-badge>

				<a href="#" title={feature.what ?? feature.why} onClick={(event) => { event.preventDefault(); actions.openEntry(feature.name); }}>{feature.name}</a>

				{feature.area === undefined
					? null
					: <span class="wa-caption-s" title="Its area.">{feature.area}</span>}

				{feature.tests.length === 0
					? null
					: running
						? <wa-spinner />
						: <wa-button size="small" appearance="plain" aria-label={`Run ${feature.name}'s tests`} onClick={() => { actions.run(feature.name, feature.tests); }}>Run its tests</wa-button>}
			</div>

			{feature.planned === undefined || feature.what === undefined
				? null
				: <div class="wa-caption-s">{feature.what}</div>}

			{feature.items.map((item) => <Item key={`${item.kind} ${item.check ?? ""} ${item.says}`} item={item} actions={actions} />)}
		</div>
	);
}

export function installWorkView(vscode: typeof vscodeApi, hub: Hub, log: Logger): void {
	const rpc = createRpcClient(hub);
	const ledgerUri = vscode.Uri.file(`${ROOT}/${ledgerPath()}`);
	const approved: string[] = [];
	const running = new Set<string>();
	let standings: TestStanding[] = [];
	let work: Work | undefined;
	const redraws = new Set<() => void>();
	const redraw = (): void => {
		for (const each of redraws) {
			each();
		}
	};

	const textOf = async (uri: vscodeApi.Uri): Promise<string | undefined> => Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => new TextDecoder().decode(bytes), () => undefined);
	const typeOf = async (path: string): Promise<vscodeApi.FileType | undefined> => Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(`${ROOT}/${path}`))).then((stat) => stat.type, () => undefined);

	const read = async (): Promise<Work> => log.span("editor.workbench.work-view.read", {
		"path": ledgerPath()
	}, async (span) => {
		const text = await textOf(ledgerUri) ?? "";
		const ledger = parseLedger(text);
		const named = [
			...new Set(Object.values(ledger).filter((entry) => entry.status === "planned").flatMap((entry) => [
				...entry.paths ?? [],
				...entry.tests ?? []
			]))
		];
		const there = new Set((await Promise.all(named.map(async (path) => ((await typeOf(path)) === undefined
			? []
			: [path])))).flat());
		const problems = vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) => diagnostics.filter((diagnostic) => diagnostic.source === "silo").map((diagnostic) => ({
			"path": vscode.workspace.asRelativePath(uri, false),
			"line": diagnostic.range.start.line,
			"check": typeof diagnostic.code === "object"
				? String(diagnostic.code.value)
				: String(diagnostic.code ?? ""),
			"message": diagnostic.message
		})));

		work = workOf({
			"ledger": ledger,
			"exists": (path) => there.has(path),
			"standings": standings,
			"findings": findingsOf(problems, ledgerPath(), text)
		});
		redraw();
		span.end({ "count": work.features.length, "findings": problems.length, "standings": standings.length });

		return work;
	});

	let asked = 0;
	const readRuns = async (): Promise<void> => log.span("editor.workbench.work-view.standings", {}, async (span) => {
		asked += 1;

		const asking = asked;
		const answer = await rpc.request("tests.standings", {}, { "timeoutMs": 60_000, "waitForResponderMs": 60_000 }).catch(() => ({ "standings": [], "runs": 0 })) as { "standings": TestStanding[]; "runs": number };

		if (asking === asked) {
			standings = answer.standings;
			await read();
		}

		span.end({ "count": answer.standings.length, "runs": answer.runs });
	});

	const testFiles = async (paths: string[]): Promise<string[]> => (await Promise.all(paths.map(async (path) => ((await typeOf(path)) === vscode.FileType.Directory
		? (await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(`${ROOT}/${path}`), "**/*"), "**/node_modules/**")).map((uri) => vscode.workspace.asRelativePath(uri, false)).filter((file) => isTestFile(file))
		: (await typeOf(path)) === undefined
				? []
				: [path])))).flat();

	const actions: Actions = {
		"openEntry": (name) => {
			void (async () => {
				const document = await vscode.workspace.openTextDocument(ledgerUri);
				const line = [
					...entryLines(document.getText())
				].find(([, each]) => each === name)?.[0] ?? 0;

				await vscode.window.showTextDocument(document, {
					"selection": new vscode.Range(line, 0, line, 0)
				});
			})().catch(() => undefined);
		},
		"openTest": (test) => {
			void (async () => {
				const document = await vscode.workspace.openTextDocument(vscode.Uri.file(`${ROOT}/${testFileOf(test)}`));
				const at = document.getText().indexOf(testTitleOf(test).split(" › ").at(-1) ?? "");
				const position = document.positionAt(Math.max(at, 0));

				await vscode.window.showTextDocument(document, {
					"selection": new vscode.Range(position, position)
				});
			})().catch(() => undefined);
		},
		"run": (name, tests) => {
			running.add(name);
			redraw();
			void log.span("editor.workbench.work-view.run", { "caller": name, "count": tests.length }, async () => runTestFiles(vscode, rpc, await testFiles(tests), approved)).finally(() => {
				running.delete(name);
				void readRuns();
			});
		}
	};

	serve(hub, "silo.work", async () => {
		await readRuns();

		return work ?? await read();
	});

	function View(): JSX.Element {
		const [, drawn] = useState(0);

		useEffect(() => {
			const again = (): void => { drawn((count) => count + 1); };

			redraws.add(again);
			again();

			return () => { redraws.delete(again); };
		}, []);

		if (work === undefined) {
			return <div class="wt">Reading the ledger…</div>;
		}

		return (
			<div class="wt wa-stack wa-gap-s">
				<div title="What's to do, by feature: the ledger's planned features, its features' failing tests and what the checks in Problems say of them. Nothing here is written down apart from the ledger.">{work.summary}</div>

				{work.features.flatMap((feature, index) => [
					...index === 0
						? []
						: [<wa-divider key={`${feature.name} divider`} />],
					<Feature key={feature.name} feature={feature} running={running.has(feature.name)} actions={actions} />
				])}

				{work.repository.length === 0
					? null
					: (
							<div class="wa-stack wa-gap-2xs" data-feature="(none)">
								<wa-divider />

								<div title="Findings about no feature: a way in or a file no feature owns, or what's left of a removed one.">No feature's</div>

								{work.repository.map((item) => <Item key={`${item.check ?? ""} ${item.says}`} item={item} actions={actions} />)}
							</div>
						)}

				{work.parked.length === 0
					? null
					: (
							<div class="wa-stack wa-gap-2xs" data-feature="(parked)">
								<wa-divider />

								<div title="Decided, and not now: not work until it's planned again.">Parked</div>

								{work.parked.map((parked) => (
									<div key={parked.name} class="wa-caption-s">
										<a href="#" onClick={(event) => { event.preventDefault(); actions.openEntry(parked.name); }}>{parked.name}</a>

										{`: ${parked.why}`}
									</div>
								))}
							</div>
						)}
			</div>
		);
	}

	registerCustomView({
		"id": "editor.work",
		"name": "Work",
		"location": ViewContainerLocation.Panel,
		"renderBody": (container: HTMLElement) => {
			workViewStyles();
			render(<View />, container);

			return {
				"dispose": () => { render(null, container); }
			};
		}
	});

	vscode.commands.registerCommand("editor.work.show", async () => {
		await vscode.commands.executeCommand("editor.work.focus");
		await readRuns();
	});

	hub.subscribe("runs.recorded", () => {
		void readRuns();
	});

	let settling: ReturnType<typeof setTimeout> | undefined;

	vscode.languages.onDidChangeDiagnostics((event) => {
		if (event.uris.some((uri) => vscode.languages.getDiagnostics(uri).some((diagnostic) => diagnostic.source === "silo")) || work?.features.some((feature) => feature.items.some((item) => item.kind === "finding")) === true) {
			clearTimeout(settling);
			settling = setTimeout(() => { void read(); }, SETTLE_MS);
		}
	});

	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(ROOT), ledgerPath()));

	for (const event of [watcher.onDidChange, watcher.onDidCreate, watcher.onDidDelete]) {
		event(() => {
			void read();
		});
	}

	void readRuns();
}
