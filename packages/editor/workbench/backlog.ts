import type { Model, Problem, Report, WorkItem } from "@brianjenkins94/backlog";
import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { BacklogAnswer, Said, WorkAnswer } from "../shared/backlog-answer";
import type { OwnExtension } from "./extensions";
import { check, load, summaryLine, testsOf, work } from "@brianjenkins94/backlog";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { serve } from "@brianjenkins94/hub";

const SETTLE_MS = 500;

// What backlog says of the workspace (F-68): its records and check's report of them, or why they couldn't be read.
export interface Backlog { "root": string; "model"?: Model; "report"?: Report; "failed"?: string }

export interface BacklogReader {
	"current": () => Backlog | undefined;
	"read": () => Promise<Backlog>;
	"listen": (listener: (backlog: Backlog) => void) => () => void;
}

// One reading for the Backlog pane and the agent's tools, read again when a record changes or a run is kept, once something
// has asked.
export function backlogReader(vscode: typeof vscodeApi, log: Logger): BacklogReader {
	const root = vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace";
	const listeners = new Set<(backlog: Backlog) => void>();
	let current: Backlog | undefined;
	let reading: Promise<Backlog> | undefined;

	async function readOnce(): Promise<Backlog> {
		using span = log.span("editor.workbench.backlog.read", { "root": root });

		let read: Backlog;

		try {
			// WORKAROUND: backlog's Logger is its own copy of util's, a class TypeScript won't take for this one, so its
			// spans start their own trace.
			const model = await load(root);

			read = {
				"root": root,
				"model": model,
				"report": check(model)
			};
		} catch (error) {
			read = {
				"root": root,
				"failed": failureText(error)
			};
		}

		current = read;

		for (const listener of listeners) {
			listener(read);
		}

		return read;
	}

	async function read(): Promise<Backlog> {
		reading ??= readOnce().finally(function() {
			reading = undefined;
		});

		return reading;
	}

	// (a run is kept as it ends, and what its tests reached is listed once its evidence is, minutes after if it's to be parsed)
	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), "{.backlog/**,.silo/runs/**,.silo/local/runs/*/*.clp,.silo/local/evidence/*/*.jsonl}"));
	let settling: ReturnType<typeof setTimeout> | undefined;

	function changed(): void {
		if (current !== undefined) {
			clearTimeout(settling);
			// (after a read that's under way, which may have passed what changed)
			settling = setTimeout(async function() {
				await reading?.catch(() => undefined);
				void read();
			}, SETTLE_MS);
		}
	}

	for (const event of [watcher.onDidChange, watcher.onDidCreate, watcher.onDidDelete]) {
		event(changed);
	}

	return {
		"current": () => current,
		"read": read,
		"listen": function(listener) {
			listeners.add(listener);

			return () => listeners.delete(listener);
		}
	};
}

const numberOf = (id: string): number => Number(id.slice(id.indexOf("-") + 1));

// A test's id is its file, then `#`, then its title (empty for a module's inline tests).
function fileOfTest(id: string): string {
	return id.includes("#")
		? id.slice(0, id.indexOf("#"))
		: id;
}

function whyOf(why: string | string[]): string {
	return Array.isArray(why)
		? why.join("\n\n")
		: why;
}

function saidOfProblem(problem: Problem, part: "error" | "finding"): Said {
	return {
		"part": part,
		"label": problem.rule,
		"says": problem.message,
		...problem["code"] === undefined && problem["decision"] === undefined
			? {}
			: { "title": `Change the code: ${problem["code"] ?? ""}\nOr the decision: ${problem["decision"] ?? ""}` }
	};
}

function saidOf(model: Model, report: Report, item: WorkItem): Said {
	if (item.part === "decide") {
		const [feature, question] = item["question"].split("#");
		const asked = model.features[feature]["questions"]?.find((each) => each.id === question);

		return { "part": "decide", "label": "decide", "says": asked?.text ?? question };
	}

	if (item.part === "regressed") {
		return { "part": "regressed", "label": "regressed", "says": "A test of it that passed fails in its latest run." };
	}

	if (item.part === "planned") {
		const waiting = (model.features[item["feature"]]["needs"] ?? []).filter((need) => report.features[need]?.state !== "built");

		return {
			"part": "planned",
			"label": "planned",
			"says": item["ready"] === true
				? "Ready: what it needs is built."
				: `Waiting on ${waiting.join(", ")}, not built yet.`
		};
	}

	return saidOfProblem(item["problem"], "finding");
}

function answerOf({ model, report, failed }: Backlog): BacklogAnswer {
	if (model === undefined || report === undefined) {
		throw new Error(`The records couldn't be read: ${failed ?? ""}`);
	}

	const items = work(report);
	const byFeature = Map.groupBy(items, (item) => item["feature"]);

	return {
		"summary": summaryLine(report),
		"errors": report.problems.filter((problem) => problem.severity === "error").map((problem) => saidOfProblem(problem, "error")),
		"features": Object.entries(model.features).toSorted(([one], [other]) => numberOf(one) - numberOf(other)).map(function([id, feature]) {
			const tests = testsOf(model, id);

			return {
				"id": id,
				"title": feature.title,
				"why": whyOf(feature.why),
				"state": report.features[id]?.state ?? "",
				...report.features[id]?.parked === true && report.features[id].state !== "built"
					? { "parked": true }
					: {},
				...feature["parent"] === undefined
					? {}
					: { "parent": feature["parent"] },
				"needs": feature["needs"] ?? [],
				"tests": tests.length,
				"files": [
					...new Set(tests.map(fileOfTest))
				],
				"items": (byFeature.get(id) ?? []).map((item) => saidOf(model, report, item))
			};
		}),
		"repository": items.filter((item) => item["feature"] === undefined || model.features[item["feature"]] === undefined).map((item) => saidOf(model, report, item))
	};
}

function workOf({ features, ...answer }: BacklogAnswer): WorkAnswer {
	return {
		...answer,
		"features": features.filter(({ items }) => items.length > 0).map(({ id, title, state, items }) => ({
			"id": id,
			"title": title,
			"state": state,
			"items": items
		})),
		"parked": features.filter(({ parked }) => parked === true).map(({ id, title, why }) => ({ "id": id, "title": title, "why": why }))
	};
}

export const backlogExtension: OwnExtension = {
	"name": "backlog",
	"contributes": {
		"commands": [
			{
				"command": "editor.backlog.show",
				"title": "Show",
				"category": "Backlog"
			}
		]
	}
};

// The records, for the shell's Backlog pane (F-68), said again as they or the runs change, and for an agent.
export function installBacklog(vscode: typeof vscodeApi, hub: Hub, reader: BacklogReader): void {
	serve(hub, "backlog.list", async () => answerOf(await reader.read()));

	serve(hub, "backlog.work", async () => workOf(answerOf(await reader.read())));

	serve(hub, "backlog.open", async function(args) {
		const { id } = args as { "id": string };
		const { root, model } = reader.current() ?? await reader.read();
		const file = model?.files.find((each) => each.id === id && !each.archived);

		if (file === undefined) {
			throw new Error(`Unable to find ${id}'s record.`);
		}

		await vscode.window.showTextDocument(vscode.Uri.file(`${root}/.backlog/${file.kind}s/${file.name}`));
	});

	reader.listen(function(backlog) {
		if (backlog.model !== undefined) {
			hub.publish("backlog.changed", answerOf(backlog));
		}
	});

	vscode.commands.registerCommand("editor.backlog.show", () => { hub.publish("backlog.show"); });
}
