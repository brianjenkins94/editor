import { METRICS_SUBJECT, MetricsHistory } from "@brianjenkins94/observability";
import * as vscode from "vscode";
import { bridgeHub } from "./hub";

const SHOWN_MS = 60_000;

// What metrics_query answers an agent, in the status bar: every context measures itself only while something listens
// (F-38), so it's listened to from the command that shows it to the one that stops it.
export function registerPerformanceStatus(context: vscode.ExtensionContext): void {
	const item = vscode.window.createStatusBarItem("editor.performance", vscode.StatusBarAlignment.Right);
	let unsubscribe: (() => void) | undefined;

	item.name = "Editor Performance";
	item.command = "editor.performance.stop";

	function stop(): void {
		unsubscribe?.();
		unsubscribe = undefined;
		item.hide();
	}

	function show(history: MetricsHistory): void {
		const series = history.summarize({ "sinceMs": SHOWN_MS });
		const longFrames = series.filter((each) => each.series.endsWith(":longFrames")).map((each) => each.latest);
		const memory = series.find((each) => each.series.endsWith(":memory.total"));
		// (a context's own readings, a whole before its parts (memory.total, fs.provider.mkdir.calls), without the parts that
		// did nothing; then the spans that failed, and how long each took, the slowest first)
		const partsOf = (each: typeof series[number]): number => each.series.split(".").length;
		const spans = series.filter((each) => each.series.includes(":spans."));
		const rows = [
			...series.filter((each) => !spans.includes(each) && (partsOf(each) <= 2 || each.max > 0)).toSorted((one, other) => partsOf(one) - partsOf(other)),
			...spans.filter((each) => each.series.endsWith(".errors") && each.max > 0),
			...spans.filter((each) => each.series.endsWith(".p95")).toSorted((one, other) => other.latest - one.latest)
		].map((each) => `| ${each.series} | ${String(each.latest)} | ${String(each.min)} | ${String(each.mean)} | ${String(each.max)} |`);

		item.text = `$(pulse) ${String(Math.round(Math.max(0, ...longFrames)))}% in long frames${memory === undefined
			? ""
			: `, ${String(Math.round(memory.latest))} MB`}`;
		item.tooltip = new vscode.MarkdownString([
			"What the editor measured in the last minute. Click to stop.",
			"",
			"| | Now | Least | Mean | Most |",
			"| --- | ---: | ---: | ---: | ---: |",
			...rows
		].join("\n"));
	}

	context.subscriptions.push(
		item,
		{ "dispose": stop },
		vscode.commands.registerCommand("editor.performance.stop", stop),
		vscode.commands.registerCommand("editor.performance.show", function() {
			if (unsubscribe !== undefined) {
				return;
			}

			const history = new MetricsHistory(SHOWN_MS / 1000);

			item.text = "$(pulse) Measuring…";
			item.show();
			unsubscribe = bridgeHub.subscribe(`${METRICS_SUBJECT}.>`, function(data) {
				history.add(data);
				show(history);
			});
		})
	);
}
