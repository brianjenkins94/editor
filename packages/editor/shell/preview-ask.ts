import type { Choice } from "@brianjenkins94/action-callout";
import { actionCallout } from "@brianjenkins94/action-callout";
import { previewAsks } from "theme/styles/shell";

export type PreviewAnswer = "allow" | "allow-always" | "deny" | "deny-always";

export interface PreviewAsk { "port": number; "capability": string; "resource": string }

const WHAT: Record<string, string> = { "net": "reach", "net.ws": "open a WebSocket to", "net.webrtc": "open a peer connection" };

const ANSWERS: ({ "value": PreviewAnswer } & Choice)[] = [
	{ "label": "Allow", "value": "allow", "appearance": "filled", "hint": "Until this server stops" },
	{ "label": "Always allow", "value": "allow-always", "appearance": "filled", "hint": "A rule in your policy, for this and the rest of its site" },
	{ "label": "Deny", "value": "deny", "appearance": "plain", "hint": "Until this server stops" },
	{ "label": "Always deny", "value": "deny-always", "appearance": "plain", "hint": "A rule in your policy, for this and the rest of its site" }
];

// (a page that's gone asks nothing: `unwatched`, so what its next one calls is asked about for itself)
export async function askInWindow(element: HTMLElement, { capability, resource }: PreviewAsk): Promise<PreviewAnswer | "unwatched"> {
	let holder = element.querySelector<HTMLElement>(":scope > [data-preview-asks]");

	if (holder === null) {
		holder = document.createElement("div");
		holder.dataset["previewAsks"] = "";
		holder.className = `${previewAsks()} wa-stack wa-gap-2xs`;
		element.append(holder);
	}

	const { promise, resolve } = Promise.withResolvers<PreviewAnswer | "unwatched">();
	const gone = new AbortController();
	const callout = actionCallout({
		"label": `This app wants to ${WHAT[capability] ?? capability}${resource === ""
			? ""
			: ` ${resource}`}.`,
		"onChoose": (event) => { resolve((event as CustomEvent<PreviewAnswer>).detail); }
	});

	callout.choices = ANSWERS;
	holder.append(callout);
	element.querySelector("iframe")?.contentWindow?.addEventListener("pagehide", () => { resolve("unwatched"); }, { "signal": gone.signal });

	try {
		return await promise;
	} finally {
		callout.remove();
		gone.abort();
	}
}
