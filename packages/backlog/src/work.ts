import type { Logger } from "@brianjenkins94/util/logger";
import type { FeatureReport, Problem, Report } from "./check";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";

export interface WorkItem {
	"part": "decide" | "regressed" | "planned" | "finding";
	// (a finding about the repository, like a decision's file name, has none)
	"feature"?: string;
	"question"?: string;
	"ready"?: boolean;
	"problem"?: Problem;
}

function isPlanned(feature: FeatureReport) {
	return !feature.parked && (feature.state === "not started" || feature.state === "under way");
}

function isOpenFinding(problem: Problem) {
	return problem.severity === "finding" && problem["acceptedBy"] === undefined;
}

export function work(report: Report, more: Problem[] = [], parent: Logger = log): WorkItem[] {
	using span = parent.span("backlog.work.work");

	const findings = [
		...report.problems,
		...more
	].filter(isOpenFinding);
	const features = Object.entries(report.features);

	return [
		...features.flatMap(([feature, entry]) => entry.questions.map((question) => ({ "part": "decide" as const, "feature": feature, "question": question }))),
		...features.filter(([, entry]) => entry.state === "regressed").map(([feature]) => ({ "part": "regressed" as const, "feature": feature })),
		...features.filter(([, entry]) => isPlanned(entry)).toSorted(([, first], [, second]) => Number(second.ready) - Number(first.ready)).map(([feature, entry]) => ({ "part": "planned" as const, "feature": feature, "ready": entry.ready })),
		...findings.flatMap((problem) => (problem.features.length === 0
			? [
					{ "part": "finding" as const, "problem": problem }
				]
			: problem.features.map((feature) => ({ "part": "finding" as const, "feature": feature, "problem": problem }))))
	];
}

export function summaryLine(report: Report, parent: Logger = log): string {
	using span = parent.span("backlog.work.summary");

	const features = Object.values(report.features);
	const planned = features.filter(isPlanned);
	const findings = report.problems.filter(isOpenFinding).length;

	const counts = [
		features.flatMap((feature) => feature.questions).length + " to decide",
		features.filter((feature) => feature.state === "regressed").length + " regressed",
		planned.length + " planned (" + planned.filter((feature) => feature.state === "under way").length + " under way)",
		findings + (findings === 1
			? " finding"
			: " findings")
	];

	return "Work: " + counts.join(", ") + "; " + features.filter((feature) => feature.parked && feature.state !== "built").length + " parked";
}

export function lineOf(problem: Problem) {
	return problem.severity + ": " + problem.message + " (" + problem.key + ")";
}

export function reportLines(model: Model, report: Report, parent: Logger = log): string[] {
	using span = parent.span("backlog.work.lines");

	const errors = report.problems.filter((problem) => problem.severity === "error");
	const findings = report.problems.filter(isOpenFinding);
	const byFeature = Object.groupBy(findings.flatMap((problem) => problem.features.map((feature) => ({ "feature": feature, "problem": problem }))), (finding) => finding.feature);

	return [
		...errors.map(lineOf),
		// (a finding about the repository, under no feature)
		...findings.filter((problem) => problem.features.length === 0).map(lineOf),
		...Object.entries(byFeature).flatMap(([feature, found]) => [
			// (an archived one can be misnamed too)
			feature + " " + (model.features[feature] ?? model.archive.features[feature]).title,
			...found.map((finding) => "  " + lineOf(finding.problem))
		]),
		// (each question no decision answers, as it was asked, so it's seen where the count is)
		...Object.entries(report.features).flatMap(([feature, entry]) => entry.questions.map((key) => "decide: " + key + " " + model.features[feature]["questions"].find((question) => feature + "#" + question.id === key).text)),
		summaryLine(report, span)
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { check } = await import("./check");
	const { load } = await import("./load");
	const { findAndReplace, kept, retitled, withRepo } = await import("./repo");

	await withRepo(findAndReplace, async function(repo) {
		const report = check(await load(repo));

		assert.equal(summaryLine(report), "Work: 0 to decide, 0 regressed, 1 planned (0 under way), 0 findings; 0 parked");

		assert.deepEqual(work(report), [
			{ "part": "planned", "feature": "F-2", "ready": true }
		]);
	});

	const unanswered = Object.fromEntries(Object.entries(findAndReplace).filter(([file]) => !file.startsWith(".backlog/decisions/")));

	await withRepo(unanswered, async function(repo) {
		const model = await load(repo);
		const report = check(model);

		assert.deepEqual(work(report), [
			{ "part": "decide", "feature": "F-1", "question": "F-1#undo-scope" },
			{ "part": "planned", "feature": "F-2", "ready": true }
		]);

		// (an open question is printed as it was asked, before the count)
		assert.deepEqual(reportLines(model, report).slice(-2), [
			"decide: F-1#undo-scope " + model.features["F-1"]["questions"][0].text,
			"Work: 1 to decide, 0 regressed, 1 planned (0 under way), 0 findings; 0 parked"
		]);
	});

	await withRepo(retitled, async function(repo) {
		const report = check(await load(repo));

		assert.equal(summaryLine(report), "Work: 0 to decide, 0 regressed, 1 planned (0 under way), 1 finding; 0 parked");

		assert.deepEqual(work(report).map((item) => [item.part, item.feature, item.problem?.key]), [
			["planned", "F-2", undefined],
			["finding", "F-2", "record.filename:F-2"]
		]);

		assert.deepEqual(reportLines(await load(repo), report), [
			"F-2 Replace within the selection",
			"  finding: " + report.problems[0].message + " (record.filename:F-2)",
			"Work: 0 to decide, 0 regressed, 1 planned (0 under way), 1 finding; 0 parked"
		]);
	});

	// A decision's file named for another title is a finding about the repository, not a feature's.
	await withRepo({
		...findAndReplace,
		".backlog/decisions/D-2 - Keep-it.json": {
			"title": "Keep the file name",
			"features": ["F-2"],
			"decision": "F-2's file keeps its first title."
		}
	}, async function(repo) {
		const report = check(await load(repo));
		const misnamed = report.problems.find((problem) => problem.features.length === 0);

		assert.deepEqual(work(report).at(-1), { "part": "finding", "problem": misnamed });
		assert.deepEqual(reportLines(await load(repo), report).at(0), lineOf(misnamed));
	});

	await withRepo({
		...findAndReplace,
		".backlog/archive/features/F-3 - Saving.json": {
			"title": "Saving a file",
			"why": "What was typed is kept.",
			"went": "The host saves."
		}
	}, async function(repo) {
		const model = await load(repo);

		assert.equal(reportLines(model, check(model))[0], "F-3 Saving a file");
	});

	await withRepo(kept, async function(repo) {
		const model = await load(repo);
		const report = check(model);

		assert.equal(report.problems.find((problem) => problem.key === "record.filename:F-2")["acceptedBy"], "D-2");
		assert.equal(summaryLine(report), "Work: 0 to decide, 0 regressed, 1 planned (0 under way), 0 findings; 0 parked");
		assert.deepEqual(reportLines(model, report), [
			"Work: 0 to decide, 0 regressed, 1 planned (0 under way), 0 findings; 0 parked"
		]);
	});
}
