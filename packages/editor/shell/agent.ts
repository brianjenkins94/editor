import type { Choice } from "@brianjenkins94/action-callout";
import type { ActivityRow } from "@brianjenkins94/activity-row";
import type { Hub } from "@brianjenkins94/hub";
import type { Exchange } from "../../debug-mcp/src/exchanges";
import type { HeldCall } from "../../debug-mcp/src/hold";
import type { AgentLinked } from "../shared/agent-link";
import type { AgentCalls, Held } from "./agent-calls";
import { activityRow } from "@brianjenkins94/activity-row";
import { actionCallout } from "@brianjenkins94/action-callout";
import { clippedText } from "@brianjenkins94/clipped-text";
import { iconButton } from "@brianjenkins94/icon-button";
import { statusLine } from "@brianjenkins94/status-line";
import { titledPane } from "@brianjenkins94/titled-pane";
import { AGENT_LINKED } from "../shared/agent-link";
import { agentCalls } from "./agent-calls";
import { showSession } from "./agent-session";
import { askedGist, gotGist, said, saidOf } from "./said";

// (as many as debug-mcp keeps)
const KEPT = 100;
// (about as much of a question as its line has room for)
const ASKED_CHARACTERS = 50;

const CHOICES = {
	"allowed": "allowed",
	"stepped": "stepped",
	"denied": "denied",
	"unanswered": "no answer"
};

const ALLOW: Choice = { "value": "allow", "label": "Allow", "variant": "success" };
const STEP: Choice = { "value": "step", "label": "Step", "variant": "brand" };
const DENY: Choice = { "value": "deny", "label": "Deny", "variant": "danger" };

interface Shown { "row": ActivityRow; "actions": HTMLElement; "body": HTMLElement; "asked": string; "asking": boolean; "chosen": boolean; "answered": boolean }

function took(ms: number) {
	return ms < 1000
		? `${String(Math.round(ms))} ms`
		: `${(ms / 1000).toFixed(1)} s`;
}

function stack(...children: Node[]): HTMLElement {
	const element = document.createElement("div");

	element.className = "wa-stack wa-gap-xs";
	element.append(...children);

	return element;
}

// The agent's calls, newest first: each what it asked and what came of it, and one that's held, asking.
function callList() {
	const element = document.createElement("div");
	const calls = new Map<string, Shown>();

	element.className = "wa-stack wa-gap-0";

	// (one that's asking stays: with its buttons gone, nobody could answer it)
	function forget(ids: string[]): void {
		for (const id of ids) {
			const { row, asking } = calls.get(id);

			if (!asking) {
				row.remove();
				calls.delete(id);
			}
		}
	}

	// The call's row, made at the top as it's first heard of.
	function shownOf({ id, tool, args }: Pick<Exchange, "id" | "tool" | "args">): Shown {
		const known = calls.get(id);

		if (known !== undefined) {
			return known;
		}

		const actions = document.createElement("div");
		const body = stack(clippedText({ "label": "Asked", "text": said(args) || "nothing" }));
		const asked = askedGist(args);
		const row = activityRow({ "label": tool, "summary": asked, "busy": true, "actions": [actions], "children": [body] });
		const shown = { "row": row, "actions": actions, "body": body, "asked": asked, "asking": false, "chosen": false, "answered": false };

		calls.set(id, shown);
		element.prepend(row);

		forget([...calls.keys()].slice(0, -KEPT));

		return shown;
	}

	// (one heard of again, as this links, stays as it is)
	function take(exchange: Exchange): void {
		const shown = shownOf(exchange);
		const { row, actions, body, asked } = shown;
		const { choice, waited, ms, outcome, characters } = exchange;

		if (choice !== undefined && !shown.chosen) {
			const how = document.createElement("span");

			shown.chosen = true;
			actions.replaceChildren();
			how.className = "wa-caption-s";
			how.textContent = `Held for ${took(waited)}, then ${choice === "unanswered"
				? "nobody answered"
				: choice}`;
			body.prepend(how);
			row.setAttribute("status", CHOICES[choice]);
			row.setAttribute("variant", "neutral");
		}

		if (outcome !== undefined && !shown.answered) {
			// (one that didn't run was answered only that it didn't)
			const ran = choice !== "denied" && choice !== "unanswered";
			const got = characters === undefined
				? gotGist(exchange.answer, exchange.args)
				: `${String(characters)} characters`;
			const cut = characters === undefined
				? ""
				: `\n… (${String(characters)} characters in all)`;

			shown.answered = true;
			row.removeAttribute("busy");
			row.setAttribute("summary", [asked, ran ? got : ""].filter((each) => each !== "").join(" → "));

			if (ran) {
				row.setAttribute("note", took(ms));
			}

			if (ran && outcome === "failed") {
				row.setAttribute("status", "failed");
				row.setAttribute("variant", "danger");
			}

			body.append(clippedText({ "label": "Got", "text": (saidOf(exchange.answer) || "nothing") + cut }));
		}
	}

	// Held, until the person answers, or nothing waits for the answer.
	async function ask(call: HeldCall, signal: AbortSignal): Promise<Held> {
		const shown = shownOf(call);
		const { row, actions, asked } = shown;
		// (what they'd be allowing is all in view)
		const opens = asked.length > ASKED_CHARACTERS && !row.hasAttribute("open");
		const { promise, resolve, reject } = Promise.withResolvers<Held>();

		shown.asking = true;
		row.removeAttribute("busy");
		row.setAttribute("status", "held");
		row.setAttribute("variant", "warning");

		if (opens) {
			row.setAttribute("open", "");
		}

		const callout = actionCallout({
			"label": `Let the agent run ${call.tool}?`,
			"onChoose": function(event) {
				const { detail } = event as CustomEvent<"allow" | "step" | "deny">;

				resolve({ "allow": detail !== "deny", ...detail === "step" ? { "step": true } : {} });
			}
		});

		callout.choices = call.steps === true
			? [ALLOW, STEP, DENY]
			: [ALLOW, DENY];
		actions.replaceChildren(callout);
		signal.addEventListener("abort", () => { reject(new Error("The agent stopped waiting.")); }, { "once": true });

		try {
			return await promise;
		} finally {
			shown.asking = false;
			actions.replaceChildren();
			row.removeAttribute("status");
			row.setAttribute("busy", "");

			if (opens) {
				row.removeAttribute("open");
			}
		}
	}

	return {
		"element": element,
		"take": take,
		"ask": ask,
		"clear": () => { forget([...calls.keys()]); }
	};
}

// Whether the browser lets this page reach this computer, as Chromium asks of a page that isn't on it; undefined where it
// doesn't ask. (the permission has had two names)
async function reachingThisComputer(): Promise<PermissionState | undefined> {
	for (const name of ["loopback-network", "local-network-access"]) {
		try {
			return (await navigator.permissions.query({ "name": name as PermissionName })).state;
		} catch {
			// (not this browser's name for it)
		}
	}

	return undefined;
}

async function whyNotLinked(url: string): Promise<string> {
	switch (await reachingThisComputer()) {
		case "prompt":
			return "Not linked: the browser is waiting for you to allow this page to reach this computer, where debug-mcp runs. Allow it in its prompt, or in the site's settings beside the address.";
		case "denied":
			return "Not linked: the browser doesn't let this page reach this computer, where debug-mcp runs. Allow local network access in the site's settings beside the address, then reload.";
		default:
			return `Not linked: is debug-mcp running at ${url}?`;
	}
}

// An agent's calls to this tab, in `container`: there once a debug-mcp is linked, `held` as one waits for the person (F-139).
export function renderAgent(container: HTMLElement, hub: Hub, { linked, held, end }: { "linked": () => void; "held": () => void; "end": HTMLElement }): void {
	const list = callList();
	const state = statusLine({ "variant": "danger" });
	let calls: AgentCalls | undefined;
	let isLinked = false;
	let at = "";

	const session = iconButton({ "icon": "message-square", "label": "The agent's session, and what it took" });
	const hold = iconButton({ "icon": "pause", "label": "Hold the agent's calls to the editor until you allow them" });
	const clear = iconButton({ "icon": "trash-2", "label": "Clear" });

	session.addEventListener("click", () => { void showSession(at, calls.tab); });
	hold.addEventListener("click", function() {
		calls.holding = !calls.holding;
		hold.toggleAttribute("pressed", calls.holding);
	});
	clear.addEventListener("click", () => { list.clear(); });

	function draw(): void {
		const actions = document.createElement("div");

		actions.className = "wa-cluster wa-gap-2xs";
		actions.append(session, hold, clear, end);
		container.append(titledPane({ "heading": "Agent", "actions": [actions], "children": [list.element], "footer": [state] }));
	}

	hub.subscribe(AGENT_LINKED, function(data) {
		const { tab, url } = data as AgentLinked;

		at = url;

		if (calls === undefined) {
			draw();
			calls = agentCalls(url, tab, {
				"call": list.take,
				"linked": async function(now) {
					isLinked = now;

					const why = now
						? ""
						: await whyNotLinked(url);

					// (it may have linked while the browser was asked)
					if (isLinked === now) {
						state.setAttribute("text", why);
					}
				},
				"held": function(call, signal) {
					held();

					return list.ask(call, signal);
				}
			});
			linked();
		} else if (calls.tab !== tab) {
			calls.tab = tab;
		}
	});
}
