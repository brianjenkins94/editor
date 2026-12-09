import type { Logger } from "@brianjenkins94/util/logger";
import * as url from "node:url";
import { exec } from "@brianjenkins94/util/exec";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";

const CLAUDE = url.fileURLToPath(new URL("../../node_modules/.bin/claude", import.meta.url));

export async function askHaiku<T>(prompt: string, schema: object, parent: Logger = log): Promise<T> {
	using _span = parent.span("debug-mcp.reader.haiku.ask");

	if ((process.env["CLAUDE_CODE_OAUTH_TOKEN"] ?? "") === "") {
		throw new Error("CLAUDE_CODE_OAUTH_TOKEN isn't set in .env, so Haiku can't be asked.");
	}

	// WARN: An API key would win over the subscription's token, and bill the API.
	const { "ANTHROPIC_API_KEY": _key, ...env } = process.env;

	// (from a folder of no project, so no .mcp.json there starts another debug-mcp)
	const result = await exec(CLAUDE, [
		"-p",
		"--model",
		"haiku",
		"--tools",
		"",
		"--strict-mcp-config",
		"--setting-sources",
		"",
		"--no-session-persistence",
		"--output-format",
		"json",
		"--json-schema",
		JSON.stringify(schema)
	], {
		"cwd": fs.tmpdir(),
		"env": env,
		"input": prompt,
		"timeoutMs": 300_000
	});

	let answer: { "is_error"?: boolean; "result"?: string; "structured_output"?: T };

	try {
		answer = JSON.parse(result.stdout);
	} catch {
		throw new Error("Haiku didn't answer: " + (result.stderr === ""
			? result.stdout
			: result.stderr));
	}

	if (!result.ok || answer.is_error === true || answer["structured_output"] === undefined) {
		throw new Error("Haiku answered with an error: " + answer["result"]);
	}

	return answer["structured_output"];
}
