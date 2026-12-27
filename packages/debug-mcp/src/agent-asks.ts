import type { Hub } from "@brianjenkins94/hub";
import type { Answer, Jobs, Question, Started, Step } from "@brianjenkins94/util/jobs";
import { serve } from "@brianjenkins94/hub";
import { createJobs } from "@brianjenkins94/util/jobs";
import { AGENT_ASK } from "../../observability/src/agent-ask";

export interface AgentAsks {
	"jobs": Pick<Jobs, "answer" | "list">;
	// (a page that's gone has nobody left to hear)
	"left": (link: string) => void;
	"close": () => Promise<void>;
}

// What the pages linked to debug-mcp ask the agent (F-229), each a job of util's that waits for its answer.
export function agentAsks(hub: Hub, tabOf: (link: string) => string | undefined): AgentAsks {
	const asked = new Map<string, { "question": Question; "link": string | undefined; "job"?: Started; "answer"?: Answer }>();
	const jobs = createJobs({
		"ask": async function({ id }: { "id": string }, step: Step) {
			const each = asked.get(id);

			each.answer = await step.ask("answer", each.question);
		}
	});

	serve(hub, AGENT_ASK, async function(question, { signal, link }) {
		const id = crypto.randomUUID();
		const tab = tabOf(link?.id ?? "");
		const each: ReturnType<typeof asked.get> = { "question": question as Question, "link": link?.id };

		asked.set(id, each);
		each.job = jobs.start("ask", {
			"id": id,
			...tab !== undefined && { "tab": tab }
		});
		signal.addEventListener("abort", () => { void each.job.stop(); }, { "once": true });

		try {
			await each.job.done;

			return each.answer;
		} finally {
			asked.delete(id);
		}
	});

	return {
		"jobs": jobs,
		"left": function(link) {
			for (const each of asked.values()) {
				if (each.link === link) {
					void each.job.stop();
				}
			}
		},
		"close": jobs.close
	};
}
