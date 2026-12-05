import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { Run } from "./runs";
import { onCommandRun } from "@brianjenkins94/monaco-vscode-api/main";
import { askRealms, linesRan, tellRealms, versionsOf } from "../shared/coverage";
import { readText, startRun } from "./runs";

const KEEP_EVERY_MS = 10 * 60_000;

function registeredIn(root: string, command: string, files: string[]) {
	return files.find((file) => readText(`${root}/${file}`).includes(`registerCommand("${command}"`));
}

export function installWaysInUsed(vscode: typeof vscodeApi, bablr: Bablr, parent: Logger): void {
	const used = new Map<string, Record<string, number[]>>();
	let versions: Record<string, string> = {};
	// (the editor as it's used is one run, from when it starts, kept again as it goes; started once there's a workspace)
	const start = (root: string) => startRun(root, {
		"title": "This editor, as used",
		"entry": "packages/editor",
		"runtime": "preview",
		"lasts": true
	}, bablr, parent);
	const opened = vscode.workspace.workspaceFolders?.[0]?.uri.path;
	let run: Run | undefined = opened === undefined
		? undefined
		: start(opened);
	let changed = false;
	let keeping = false;

	void onCommandRun(function(command) {
		const mark = crypto.randomUUID();

		// This realm's counts as the command starts: the other realms' come over the channel, a moment later.
		(globalThis as { "__evidence"?: { "mark": (mark: string) => void } }).__evidence?.mark(mark);
		tellRealms({ "ask": "mark", "id": mark });

		return () => {
			void askRealms({ "ask": "since", "id": mark }).then(function(answers) {
				const key = `command|${command}`;
				const ran = linesRan(answers, used.get(key));

				versions = versionsOf(answers, versions);

				if (Object.keys(ran).length > 0) {
					used.set(key, ran);
					changed = true;
				}
			});
		};
	});

	const keep = () => {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.path;

		if (!changed || keeping || root === undefined) {
			return;
		}

		keeping = true;
		changed = false;
		void parent.span("editor.workbench.ways-in.keep", { "ways": used.size }, async function(span) {
			try {
				// A way in of the editor's is one its code registers: VS Code's own commands (the palette's, say) aren't kept.
				const ways = [...used].flatMap(([name, ran]) => {
					const file = registeredIn(root, name.slice("command|".length), Object.keys(ran));

					return file === undefined
						? []
						: [
								{ "file": file, "name": name, "ran": ran }
							];
				});

				run ??= start(root);
				await run.keep({
					"exit": 0,
					"versions": versions,
					"reach": {
						"tests": ways,
						"replaced": (test) => used.has(test.name)
					}
				});
				span.end({ "ways": ways.length });
			} catch (error) {
				span.error("the ways in used weren't kept", {
					"error": error instanceof Error
						? error.message
						: String(error)
				});
			} finally {
				keeping = false;
			}
		});
	};

	setInterval(keep, KEEP_EVERY_MS);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") {
			keep();
		}
	});
}
