import { execFileSync } from "node:child_process";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";

export async function withRepo(files: Record<string, unknown>, run: (repo: string) => unknown) {
	const repo = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-"));

	try {
		for (const [file, contents] of Object.entries(files)) {
			await fs.mkdir(path.join(repo, path.dirname(file)), { "recursive": true });
			await fs.writeFile(path.join(repo, file), typeof contents === "string"
				? contents
				: JSON.stringify(contents, undefined, 2) + "\n");
		}

		execFileSync("git", ["init", "--quiet"], { "cwd": repo });
		execFileSync("git", [
			"-c",
			"core.autocrlf=false",
			"add",
			"--all"
		], { "cwd": repo });

		await run(repo);
	} finally {
		await fs.rm(repo, { "force": true, "recursive": true });
	}
}
