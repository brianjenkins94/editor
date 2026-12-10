import type * as vscodeApi from "vscode";
import type { RunInfo } from "../shared/runs";
import type { RunRegistry } from "./running";

const NOTICED_MS = 100;

const ICONS: Record<RunInfo["state"], string> = {
	"running": "sync~spin",
	"exited": "pass",
	"failed": "error",
	"stopped": "circle-slash"
};

// How long, in seconds under a minute, then in minutes.
function lasted(ms: number): string {
	const seconds = Math.round(ms / 1000);

	return seconds < 60
		? `${String(seconds)} s`
		: `${String(Math.round(seconds / 60))} min`;
}

// How long the editor froze while it ran, once it's long enough to notice.
function frozeOf({ frozeMs = 0 }: RunInfo): string {
	return frozeMs < NOTICED_MS
		? ""
		: `, the editor froze ${(frozeMs / 1000).toFixed(1)} s`;
}

// How a run ended, as a shell has it.
function endOf(run: RunInfo): string {
	if (run.state === "stopped") {
		return "stopped";
	}

	return run.state === "exited"
		? "exited 0"
		: `failed with ${String(run.exitCode)}`;
}

// What's running, in the status bar: how many runs are, or how the last one ended. It opens the list of runs, where one
// that's running stops, and one that ended says how, and each how long the editor froze while it ran.
export function installRunningStatus(vscode: typeof vscodeApi, runs: RunRegistry): void {
	const item = vscode.window.createStatusBarItem("editor.running", vscode.StatusBarAlignment.Left, 50);

	// (not the long frames the shell measures: only the tab's top window is told of those)
	if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
		new PerformanceObserver(function(list) {
			for (const { startTime, duration } of list.getEntries()) {
				runs.froze(performance.timeOrigin + startTime, duration);
			}
		}).observe({ "type": "longtask" });
	}

	item.name = "Running";
	item.command = "editor.running.show";

	runs.onChange(function() {
		const listed = runs.list();
		const running = listed.filter((run) => run.state === "running");
		const [last] = listed;

		if (running.length > 0) {
			item.text = `$(${ICONS.running}) ${String(running.length)} running`;
			item.tooltip = running.map((run) => run.title).join("\n");
		} else {
			item.text = `$(${ICONS[last.state]}) ${last.title}`;
			item.tooltip = `${last.title}: ${endOf(last)}`;
		}

		item.show();
	});

	vscode.commands.registerCommand("editor.running.show", function() {
		const stop = {
			"iconPath": new vscode.ThemeIcon("debug-stop"),
			"tooltip": "Stop"
		};
		const picker = vscode.window.createQuickPick<vscodeApi.QuickPickItem & { "id": string }>();

		function fill() {
			picker.items = runs.list().map((run) => ({
				"id": run.id,
				"label": `$(${ICONS[run.state]}) ${run.title}`,
				"description": (run.state === "running"
					? `running for ${lasted(Date.now() - run.startedAt)}`
					: `${endOf(run)}, ${lasted(Date.now() - (run.endedAt ?? run.startedAt))} ago`) + frozeOf(run),
				"detail": run.cwd,
				"buttons": run.state === "running"
					? [stop]
					: []
			}));
		}

		const unfollow = runs.onChange(fill);

		picker.title = "Running";
		picker.placeholder = runs.list().length === 0
			? "Nothing has run yet."
			: "What's running, and what ran lately";
		picker.onDidTriggerItemButton(function({ "item": picked }) {
			runs.stop(picked.id);
		});
		picker.onDidHide(function() {
			unfollow();
			picker.dispose();
		});
		fill();
		picker.show();
	});
}
