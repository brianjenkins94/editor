/** @jsxImportSource preact */
import type { Model, Problem, Report, WorkItem } from "@brianjenkins94/backlog";
import type { Hub } from "@brianjenkins94/hub";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import type { Backlog, BacklogReader } from "./backlog";
import type { OwnExtension } from "./extensions";
import { summaryLine, work } from "@brianjenkins94/backlog";
import { serve } from "@brianjenkins94/hub";
import { registerCustomView, ViewContainerLocation } from "@brianjenkins94/monaco-vscode-api/main";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { openRecord, StateBadge, whyOf } from "./backlog";
import "theme/components/badge";
import "theme/components/divider";

// What an item says, as `backlog check` would: a question's text, what a planned feature waits on, a finding's message.
interface Said { "part": WorkItem["part"] | "error"; "label": string; "says": string; "title"?: string }

const PART_VARIANT: Record<Said["part"], "brand" | "warning" | "danger"> = {
	"error": "danger",
	"decide": "brand",
	"regressed": "danger",
	"planned": "brand",
	"finding": "warning"
};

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

// What Work shows, for the view and for an agent (`backlog.work`, work_list).
export interface WorkAnswer {
	"summary": string;
	"errors": Said[];
	"features": { "id": string; "title": string; "state": string; "items": Said[] }[];
	"repository": Said[];
	"parked": { "id": string; "title": string; "why": string }[];
}

function workOf(backlog: Backlog): WorkAnswer | undefined {
	const { model, report } = backlog;

	if (model === undefined || report === undefined) {
		return undefined;
	}

	const items = work(report);
	const byFeature = Map.groupBy(items.filter((item) => item["feature"] !== undefined), (item) => item["feature"]);

	return {
		"summary": summaryLine(report),
		"errors": report.problems.filter((problem) => problem.severity === "error").map((problem) => saidOfProblem(problem, "error")),
		"features": [...byFeature].map(([id, each]) => ({
			"id": id,
			"title": model.features[id]?.title ?? "",
			"state": report.features[id]?.state ?? "",
			"items": each.map((item) => saidOf(model, report, item))
		})),
		"repository": items.filter((item) => item["feature"] === undefined).map((item) => saidOf(model, report, item)),
		"parked": Object.entries(report.features).filter(([, feature]) => feature.parked && feature.state !== "built").map(([id]) => ({
			"id": id,
			"title": model.features[id].title,
			"why": whyOf(model.features[id].why)
		}))
	};
}

function Item({ said }: { "said": Said }): JSX.Element {
	return (
		<div class="wa-cluster wa-gap-2xs wa-caption-s">
			<wa-badge variant={PART_VARIANT[said.part]} appearance="outlined">{said.label}</wa-badge>

			<span title={said.title}>{said.says}</span>
		</div>
	);
}

function Work({ reader, onOpen }: { "reader": BacklogReader; "onOpen": (id: string) => void }): JSX.Element {
	const [backlog, setBacklog] = useState(reader.current());

	useEffect(function() {
		const unlisten = reader.listen(setBacklog);

		void reader.read();

		return unlisten;
	}, [reader]);

	if (backlog === undefined) {
		return <div class="wa-caption-s">Reading the records…</div>;
	}

	const answer = workOf(backlog);

	if (answer === undefined) {
		return <div class="wa-caption-s">{`The records couldn't be read: ${backlog.failed ?? ""}`}</div>;
	}

	function link(id: string): JSX.Element {
		function open(event: Event): void {
			event.preventDefault();
			onOpen(id);
		}

		return <a href="#" onClick={open}>{id}</a>;
	}

	return (
		<div class="wa-stack wa-gap-s">
			<div title="What's to do, by feature, as `backlog check` prints it: questions to decide, what regressed, what's planned, and the open findings.">{answer.summary}</div>

			{answer.errors.map((said) => <Item key={said.says} said={said} />)}

			{answer.features.map((feature) => (
				<div key={feature.id} class="wa-stack wa-gap-2xs" data-feature={feature.id}>
					<wa-divider />

					<div class="wa-cluster wa-gap-xs">
						{feature.state === ""
							? null
							: <StateBadge state={backlog.report.features[feature.id].state} />}

						{link(feature.id)}

						<span>{feature.title}</span>
					</div>

					{feature.items.map((said) => <Item key={`${said.label} ${said.says}`} said={said} />)}
				</div>
			))}

			{answer.repository.length === 0
				? null
				: (
						<div class="wa-stack wa-gap-2xs" data-feature="(none)">
							<wa-divider />

							<div title="Findings about the repository, not a feature: a decision's file name, say.">No feature's</div>

							{answer.repository.map((said) => <Item key={said.says} said={said} />)}
						</div>
					)}

			{answer.parked.length === 0
				? null
				: (
						<div class="wa-stack wa-gap-2xs" data-feature="(parked)">
							<wa-divider />

							<div title="Decided, and not now: not work until it's planned again.">Parked</div>

							{answer.parked.map((parked) => (
								<div key={parked.id} class="wa-caption-s" title={parked.why}>
									{link(parked.id)}

									{` ${parked.title}`}
								</div>
							))}
						</div>
					)}
		</div>
	);
}

export const workViewExtension: OwnExtension = {
	"name": "work-view",
	"contributes": {
		"commands": [
			{
				"command": "editor.work.show",
				"title": "Show Work",
				"category": "Backlog"
			}
		]
	}
};

// Backlog: Show Work (F-68): the work `backlog check` prints, by feature, read again as the records and runs change.
export function installWorkView(vscode: typeof vscodeApi, hub: Hub, reader: BacklogReader): void {
	serve(hub, "backlog.work", async function() {
		const backlog = await reader.read();
		const answer = workOf(backlog);

		if (answer === undefined) {
			throw new Error(`The records couldn't be read: ${backlog.failed ?? ""}`);
		}

		return answer;
	});

	registerCustomView({
		"id": "editor.work",
		"name": "Work",
		"location": ViewContainerLocation.Panel,
		"renderBody": function(container: HTMLElement) {
			render(
				(
					<Work
						reader={reader}
						onOpen={(id) => {
							const backlog = reader.current();

							if (backlog !== undefined) {
								void openRecord(vscode, backlog, id);
							}
						}}
					/>
				),
				container
			);

			return {
				"dispose": () => { render(null, container); }
			};
		}
	});

	vscode.commands.registerCommand("editor.work.show", async function() {
		await vscode.commands.executeCommand("editor.work.focus");
		await reader.read();
	});
}
