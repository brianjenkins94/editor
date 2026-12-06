import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import { serve } from "@brianjenkins94/hub";

const TRIES = 55;
const TRY_MS = 2000;

// The history extension asked through its command (`history.reach`), opening a TypeScript file first if none is open, as
// its TypeScript server only starts for one, and asked again until it's read the program.
function historyAsker(vscode: typeof vscodeApi): (command: string, target: string, signal: AbortSignal) => Promise<unknown> {
	let woken: Promise<void> | undefined;
	const wake = async (): Promise<void> => {
		woken ??= (async () => {
			if (!vscode.workspace.textDocuments.some((document) => /^(?:typescript|javascript)(?:react)?$/u.test(document.languageId))) {
				const [file] = await vscode.workspace.findFiles("**/*.{ts,tsx}", "**/node_modules/**", 1);

				if (file !== undefined) {
					await vscode.workspace.openTextDocument(file);
				}
			}
		})().catch(() => {
			// (no TypeScript to open: the answer says it isn't read)
		}).finally(() => {
			woken = undefined;
		});

		return woken;
	};

	const unanswered = (answer: unknown): boolean => answer === undefined || (answer as { "ready"?: unknown }).ready === false;

	return async (command, target, signal) => {
		const ask = async (): Promise<unknown> => Promise.resolve(vscode.commands.executeCommand(command, target)).catch(() => undefined);
		let answer = await ask();

		if (unanswered(answer)) {
			await wake();
		}

		for (let tried = 1; unanswered(answer) && tried < TRIES && !signal.aborted; tried += 1) {
			await new Promise((resolve) => {
				setTimeout(resolve, TRY_MS);
			});
			answer = await ask();
		}

		return answer;
	};
}

// What a way in reaches, for an agent (`code.reach`, `code_reach`): the same answer History: What a Way In Reaches…
// shows (F-67).
export function installCodeReach(vscode: typeof vscodeApi, hub: Hub): void {
	const asked = historyAsker(vscode);

	serve(hub, "code.reach", async (args, { signal }) => {
		const { target } = (args ?? {}) as { "target"?: unknown };

		if (typeof target !== "string" || target.trim() === "") {
			throw new TypeError("code.reach takes { target }: a way in's key (`hub request|code.reach`) or its id.");
		}

		return await asked("history.reach", target.trim(), signal) ?? { "ready": false, "error": "The history extension didn't answer." };
	});
}
