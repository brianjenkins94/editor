// A tab whose link closed, at `at` (Date.now()). `left`: its page said it was going (a reload, a close, a navigation).
// `crashed`: it didn't, and it speaks the protocol that would have (its renderer crashed, or it was closed without running
// its unload: Playwright's page.close(), a discarded tab). `unknown`: an older page, which never says.
export interface GoneTab {
	"tab": string;
	"url": string;
	"title": string;
	"how": "left" | "crashed" | "unknown";
	"at": number;
}

// What a gone tab's going says, in a sentence: `when` after what it did (" during the call").
export function sayGone({ tab, how }: GoneTab, when = ""): string {
	switch (how) {
		case "left":
			return `tab ${tab} reloaded or was closed${when} (its page said it was going)`;

		case "crashed":
			return `tab ${tab} crashed${when} (its link dropped without its page saying it was going: its renderer died — out of memory is "Aw, Snap!", error code 5 — or it was closed without running its unload, as Playwright's page.close() and a discarded tab are)`;

		case "unknown":
		default:
			return `tab ${tab} went away${when} (reloaded, closed or crashed)`;
	}
}
