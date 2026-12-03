import type { Logger } from "@brianjenkins94/util/logger";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type * as vscodeApi from "vscode";
import { onCommandRun } from "@brianjenkins94/monaco-vscode-api/main";
import { envelopeLine, userSlug } from "@brianjenkins94/util/silo/evidence";
import { runsPath } from "@brianjenkins94/util/silo/layout";
import { fs } from "@zenfs/core";
import { askRealms, linesRan, tellRealms } from "../shared/coverage";
import { environment, keepReach, readText } from "../spec/run";

const KEEP_EVERY_MS = 10 * 60_000;

function registeredIn(root: string, command: string, files: string[]) {
	return files.find((file) => readText(`${root}/${file}`).includes(`registerCommand("${command}"`));
}

export function installWaysInUsed(vscode: typeof vscodeApi, parent: Logger): void {
	const used = new Map<string, Record<string, number[]>>();
	const id = crypto.randomUUID();
	const startedAt = new Date().toISOString();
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
				const user = userSlug(readText(`${root}/.git/config`)) ?? "local";
				const endedAt = new Date().toISOString();
				const run: RunEnvelope = {
					"type": "run",
					"id": id,
					"title": "This editor, as used",
					"entry": "packages/editor",
					"cwd": "",
					"startedAt": startedAt,
					"endedAt": endedAt,
					"exit": 0,
					"user": user,
					"environment": environment(),
					"files": {}
				};
				const kept = `${root}/${runsPath(user)}`;

				await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
				await fs.promises.appendFile(kept, envelopeLine(run));
				// A way in of the editor's is one its code registers: VS Code's own commands (the palette's, say) aren't kept.
				const ways = [...used].flatMap(([name, ran]) => {
					const file = registeredIn(root, name.slice("command|".length), Object.keys(ran));

					return file === undefined ? [] : [{ "file": file, "name": name, "ran": ran }];
				});

				await keepReach(root, (test) => used.has(test.name), ways, endedAt);
				span.end({ "kept": kept });
			} catch (error) {
				span.error("the ways in used weren't kept", { "error": error instanceof Error ? error.message : String(error) });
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
