import type { AppWindow } from "@brianjenkins94/app-window";
import { browserFrame } from "@brianjenkins94/browser-frame";

const WIDTH = 720;
const HEIGHT = 560;
const AT = 96;

let shown: AppWindow | undefined;

// The agent's session, in a window over the editor: what was said, what each turn took, and what in the last reply needs
// the person (F-77, F-203). A transcript holds whatever the agent read, so it's a page debug-mcp serves from this machine,
// which this one frames and can't read. It's asked from there too, about what's in front of the person in `tab` (F-280).
// `url` is where debug-mcp is linked.
export async function showSession(url: string, tab: string): Promise<void> {
	// (dockview is loaded with the first window: D-79)
	const { appWindow } = await import("@brianjenkins94/app-window");

	if (shown?.isConnected === true) {
		shown.toFront();

		return;
	}

	shown = appWindow({
		"label": "Agent session",
		"closable": true,
		"width": WIDTH,
		"bodyHeight": HEIGHT,
		"initialLeft": AT,
		"initialTop": AT,
		"storageKey": "agent-session",
		"children": [
			browserFrame({
				"label": "The agent's session",
				// (it copies the replies written in it)
				"allow": "clipboard-write; local-network-access; loopback-network",
				"src": new URL(`/reader/?tab=${encodeURIComponent(tab)}`, url.replace(/^ws/u, "http")).href
			})
		],
		"onClose": () => { shown.remove(); }
	});
	document.body.append(shown);
}
