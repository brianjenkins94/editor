import type { Hub } from "@brianjenkins94/hub";
import type { DebugMcp } from "./server";
import { requestOnce, serving } from "@brianjenkins94/hub";

// What the agent pane serves while it holds the agent's calls (the editor's shell/agent-calls.ts), each editor tab's its
// own, by the tab's id after this: asked before a call reaches its tab, it answers once the person has allowed or denied
// it. It's asked on the inspectors' own hub (server.ts), so nothing on a tab's hub hears it or can answer it.
// WARN: A preview's page is as trusted as the editor (F-65): it's at the editor's own origin, so one that sets out to
// could link here as the pane does, or press its buttons.
export const AGENT_HOLD = "agent.hold";

// Where an inspector links, its address's path: to the inspectors' hub, not the tabs'.
export const INSPECTOR_PATH = "/inspector";

// How long a held call waits for the person. Past it nobody has answered, and a call nobody allowed doesn't run.
const HOLD_MS = 10 * 60_000;

export interface HeldCall {
	"id": string;
	"tool": string;
	"args": Record<string, unknown>;
	// (the editor tab it's going to: for an app in a preview, the tab the preview is in)
	"tab": string;
	// (its code is the workspace's, so the person can step through it)
	"steps"?: true;
}

// What became of a held call: only one that's allowed or stepped runs.
export type Choice = "allowed" | "stepped" | "denied" | "unanswered";

// Aborts once an inspector linked now has gone and none that's left holds calls: closed or reloaded, it can't answer for
// what it was asked, and the agent would wait out HOLD_MS. (Not as Hold is turned off: its buttons are still there.)
function holderGone(hub: Hub, hold: string): { "signal": AbortSignal; "done": () => void } {
	const gone = new AbortController();
	const ids = () => hub.inspect().links.map(({ id }) => id);
	const asked = ids();
	const done = hub.tap(function({ type }) {
		if (type !== "topology") {
			return;
		}

		const left = ids();

		if (!serving(hub, hold) && asked.some((id) => !left.includes(id))) {
			gone.abort();
		}
	});

	return { "signal": gone.signal, "done": done };
}

// What the person chose for `call`, once they have, and what the agent is told when it isn't to run; undefined when
// nothing holds its tab's calls. `cancelled` aborts as the agent stops waiting: the person isn't asked any longer, and it
// doesn't run.
export async function chosen(debugMcp: DebugMcp, call: HeldCall, cancelled: AbortSignal): Promise<{ "choice": Choice; "why"?: string } | undefined> {
	const hold = AGENT_HOLD + "." + call.tab;

	if (!serving(debugMcp.inspectors, hold)) {
		return undefined;
	}

	const { signal, done } = holderGone(debugMcp.inspectors, hold);
	const answer = await requestOnce(debugMcp.inspectors, hold, call, { "timeoutMs": HOLD_MS, "signal": AbortSignal.any([signal, cancelled]) }).catch(() => undefined).finally(done) as { "allow"?: boolean; "step"?: boolean } | undefined;

	if (cancelled.aborted) {
		return { "choice": "unanswered", "why": `The agent stopped waiting before anyone answered whether ${call.tool} may run, so it didn't.` };
	}

	if (signal.aborted) {
		return { "choice": "unanswered", "why": `The inspector closed before anyone answered whether ${call.tool} may run, so it didn't.` };
	}

	if (answer === undefined) {
		return { "choice": "unanswered", "why": `Nobody answered whether ${call.tool} may run, so it didn't.` };
	}

	if (answer.allow !== true) {
		return { "choice": "denied", "why": `The person denied ${call.tool}.` };
	}

	return {
		"choice": answer.step === true && call.steps === true
			? "stepped"
			: "allowed"
	};
}
