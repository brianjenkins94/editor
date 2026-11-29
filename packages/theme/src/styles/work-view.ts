/**
 * theme/styles/work-view — Work: Web Awesome's badges, buttons and layout classes, in a body that scrolls whatever size
 * the panel lays it out to.
 */
import { stylesheet } from "../stitches";

export const workViewStyles = stylesheet({
	".wt": {
		"position": "absolute",
		"inset": 0,
		"overflow": "auto",
		"boxSizing": "border-box",
		"padding": "var(--wa-space-s)"
	}
});
