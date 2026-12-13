import type { ToolResult } from "@brianjenkins94/util/mcp/tool";
import { isEntry } from "@brianjenkins94/util/env";
import { ok } from "@brianjenkins94/util/mcp/tool";
import { judicial, redline } from "@brianjenkins94/util/silo/enforce/decide";

// A call a run stopped at that its policy hasn't decided, as script_run and terminal_run answer with it (F-58).
export interface Asking { "capability": string; "callee": string; "resource": string; "session": string }

// What a call reaches, as silo names it: `exec:<program>`, `net:<host>`, `fs:write:<path>`. A fetch whose host can't be
// read is `net:*`, on BERNARD's list.
export function scopeOf({ capability, resource }: Pick<Asking, "capability" | "resource">): string {
	if (capability === "exec") {
		return "exec:" + resource.trim().split(/\s+/u)[0];
	}

	if (capability === "net") {
		return "net:" + (URL.parse(resource)?.host ?? "*");
	}

	return capability + ":" + resource;
}

// A tool's answer, with its run's question taken up before the agent sees it: one on BERNARD's list is the person's alone,
// in the Margin, and one JUDICIAL decides is answered as the Margin's buttons would, by `decide`. With JUDICIAL unset, or
// "ask", the question reaches the agent as it was asked.
export async function judged(result: ToolResult, tool: string, decide: (choice: "allow-once" | "deny", session: string) => Promise<unknown>): Promise<ToolResult> {
	let answer: { "asking"?: Asking } | undefined;

	try {
		answer = JSON.parse(result.content[0]?.text ?? "") as typeof answer;
	} catch {
		return result;
	}

	const asking = answer?.asking;

	if (result.isError === true || typeof asking?.session !== "string") {
		return result;
	}

	const scope = scopeOf(asking);

	if (redline(scope)) {
		return ok({ ...answer, "asking": { ...asking, "bernard": `${scope} is on BERNARD's list of what only a person decides` } });
	}

	const verdict = judicial({ ...asking, "scope": scope, "tool": tool });

	if (verdict === null) {
		return result;
	}

	const { "asking": _, ...rest } = answer;

	return ok({
		...rest,
		"judicial": { "scope": scope, ...verdict },
		"decided": await decide(verdict.behavior === "allow" ? "allow-once" : "deny", asking.session)
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const asking = (capability: string, resource: string): ToolResult => ({
		"content": [{ "type": "text", "text": JSON.stringify({ "output": "", "asking": { "capability": capability, "callee": "fetch", "resource": resource, "session": "s-1" } }) }]
	});
	const decisions: string[] = [];
	const decide = async (choice: string, session: string): Promise<unknown> => {
		decisions.push(`${choice} ${session}`);

		return Promise.resolve({ "ended": true });
	};
	const valueOf = (result: ToolResult): Record<string, unknown> => JSON.parse(result.content[0].text) as Record<string, unknown>;

	assert.equal(scopeOf({ "capability": "exec", "resource": "git push origin main" }), "exec:git");
	assert.equal(scopeOf({ "capability": "net", "resource": "https://registry.npmjs.org/eslint" }), "net:registry.npmjs.org");

	process.env["JUDICIAL"] = "deny";

	const denied = valueOf(await judged(asking("net", "https://example.com/"), "terminal_run", decide));

	assert.deepEqual(denied["judicial"], { "scope": "net:example.com", "behavior": "deny", "message": "JUDICIAL=deny" });
	assert.equal(denied["asking"], undefined);
	assert.deepEqual(decisions, ["deny s-1"]);

	process.env["JUDICIAL"] = "allow";

	const kept = valueOf(await judged(asking("exec", "rm -rf build"), "terminal_run", decide));

	assert.match((kept["asking"] as Record<string, string>)["bernard"], /exec:rm/u, "a call on BERNARD's list isn't JUDICIAL's to answer");
	assert.deepEqual(decisions, ["deny s-1"]);

	delete process.env["JUDICIAL"];

	const unasked = asking("net", "https://example.com/");

	assert.equal(await judged(unasked, "terminal_run", decide), unasked, "with no JUDICIAL, the agent is asked");
}
