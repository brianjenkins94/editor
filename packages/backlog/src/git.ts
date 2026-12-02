import type { Logger } from "@brianjenkins94/util/logger";
import { execFileSync } from "node:child_process";
import { log } from "@brianjenkins94/util/logger";

// TODO: A copy of silo's filesOf (packages/silo/src/git.ts at before-rebuild), without its isomorphic-git fallback for where nothing can be spawned (ENOSYS). silo's is async, and load isn't yet: one copy once load runs in the browser
export function filesOf(repo: string, parent: Logger = log): string[] {
	using span = parent.span("backlog.git.files", { "repo": repo });

	return execFileSync("git", ["ls-files"], { "cwd": repo, "encoding": "utf8", "maxBuffer": 1 << 28 }).split("\n").filter((file) => file !== "");
}
