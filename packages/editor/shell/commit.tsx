import type { ShellContext } from "./feature";
import { errText, githubLog } from "./feature";

export interface CommitOutcome { "said": string; "failed": boolean; "made"?: string }

export interface PickedFile { "path": string; "except"?: number[] }

export async function commitOnly(rpc: Pick<ShellContext["rpc"], "request">, message: string, files: PickedFile[], why: string): Promise<CommitOutcome> {
	return githubLog.span("editor.shell.commit.commitOnly", { "count": files.length }, async (span) => {
		try {
			const committed = await rpc.request("git.commit", { "message": message, "files": files }, { "timeoutMs": 600_000 }) as { "oid": string; "tests"?: string };
			const made = committed.oid.slice(0, 7);

			return { "said": `Committed ${made}, not pushed: ${why}${committed.tests === undefined ? "" : `. ${committed.tests}`}`, "failed": false, "made": made };
		} catch (failure) {
			span.error("commit failed", { "error": errText(failure) });

			return { "said": failure instanceof Error ? failure.message : "Commit failed", "failed": true };
		}
	});
}
