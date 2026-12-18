/** @jsxImportSource preact */
import type { Model, Report, State } from "@brianjenkins94/backlog";
import type { Logger } from "@brianjenkins94/util/logger";
import type { JSX } from "preact";
import type * as vscodeApi from "vscode";
import { check, load } from "@brianjenkins94/backlog";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { useEffect, useState } from "preact/hooks";
import "theme/components/badge";

const SETTLE_MS = 500;

// What backlog says of the workspace (F-68): its records and check's report of them, or why they couldn't be read.
export interface Backlog { "root": string; "model"?: Model; "report"?: Report; "failed"?: string }

export interface BacklogReader {
	"current": () => Backlog | undefined;
	"read": () => Promise<Backlog>;
	"listen": (listener: (backlog: Backlog) => void) => () => void;
}

// One reading for both views and the agent's tool, read again when a record changes or a run is kept, once something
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

	const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), "{.backlog/**,.silo/runs/**,.silo/local/raw/**}"));
	let settling: ReturnType<typeof setTimeout> | undefined;

	function changed(): void {
		if (current !== undefined) {
			clearTimeout(settling);
			settling = setTimeout(function() {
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

// The records as `reader` has them, read again as a view opens and kept as they change.
export function useBacklog(reader: BacklogReader): Backlog | undefined {
	const [backlog, setBacklog] = useState(reader.current());

	useEffect(function() {
		const unlisten = reader.listen(setBacklog);

		void reader.read();

		return unlisten;
	}, [reader]);

	return backlog;
}

export async function openRecord(vscode: typeof vscodeApi, backlog: Backlog, id: string): Promise<void> {
	const file = backlog.model?.files.find((each) => each.id === id && !each.archived);

	if (file !== undefined) {
		await vscode.window.showTextDocument(vscode.Uri.file(`${backlog.root}/.backlog/${file.kind}s/${file.name}`));
	}
}

const STATE_VARIANT: Record<State, "brand" | "neutral" | "warning" | "success" | "danger"> = {
	"idea": "neutral",
	"untested": "warning",
	"not started": "neutral",
	"under way": "brand",
	"built": "success",
	"regressed": "danger"
};

const STATE_TITLE: Record<State, string> = {
	"idea": "It owns no code yet, and no test is known for it.",
	"untested": "It owns code, and no test is known for it.",
	"not started": "Its tests are known, and none has passed yet.",
	"under way": "Some of its tests have passed, not all yet.",
	"built": "Each of its tests has passed, and none fails now.",
	"regressed": "A test of it that passed fails now."
};

export function StateBadge({ state }: { "state": State }): JSX.Element {
	return <wa-badge variant={STATE_VARIANT[state]} appearance="outlined" title={STATE_TITLE[state]}>{state}</wa-badge>;
}

export function whyOf(why: string | string[]): string {
	return Array.isArray(why)
		? why.join("\n\n")
		: why;
}
