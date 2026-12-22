/**
 * theme/styles/shell — the shell's chrome (editor/shell/shell.tsx): its page, top bar, pane, rail and the diff overlay, besides Web Awesome and the recipes.
 */
import { css, globalCss } from "../stitches";

// Structural CSS — the little that wa-page doesn't give us: full-viewport height, the editor iframe filling `main`,
// the diff overlay, and the collapse widths. All via theme tokens (stitches objects, not CSS strings).
export const injectGlobals = globalCss({
	// `clip`, not `hidden`: the shell page must never scroll, and a hidden overflow still scrolls programmatically — as
	// when VS Code focuses an editor in a dock panel mid-layout and the browser scrolls the page to show it.
	"html, body": { "height": "100%", "margin": 0, "overflow": "clip" },
	"body": { "backgroundColor": "var(--wa-color-surface-default)", "color": "var(--wa-color-text-normal)", "fontFamily": "var(--wa-font-family-body)" },
	// The shell fills the viewport; it has no menu.
	".wa-shell": { "height": "100vh", "--menu-width": "0px" }
});

// The top bar: branding + icon actions, spread across the header. wa-button (plain) for every control.
export const topBar = css({ "height": "40px", "padding": "0 var(--wa-space-s)", "borderBottom": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)" });

export const spacer = css({ "flex": "1 1 auto" });

// The editor and the pane beside it, each as tall as the page. The divider is a line, dragged from just past it: any wider
// would take clicks from the editor's scrollbar.
export const splitPane = css({
	"height": "100%",
	"gridAutoRows": "100%",
	"--divider-width": "var(--wa-border-width-s)",
	"--divider-hit-area": "7px"
});

// The pane collapsed: a column of icon-buttons from its top.
export const railRegion = css({ "paddingBlockStart": "var(--wa-space-2xs)" });

// Keeps an imperatively-mounted region (the git panel) in the DOM but out of view while its pane is collapsed.
export const sideHost = css({ "flex": "1 1 0", "minHeight": 0 });

// The dock fills the `main` region (the editor iframe is its fixed panel); the diff overlay covers it when a file is opened.
// The editor, filling the main region.
export const editorFrame = css({
	"position": "absolute",
	"inset": 0,
	"display": "block",
	"width": "100%",
	"height": "100%",
	"border": 0
});

export const mainWrap = css({ "position": "relative", "height": "100%" });

// A file's diff, over the editor.
export const overlay = css({
	"position": "absolute",
	"inset": 0,
	"zIndex": 20,
	"backgroundColor": "var(--wa-color-surface-default)"
});

/** A preview window's page, filling its body, on a browser page's own background (a frame is transparent). */

/** A preview window's body: its page, and DevTools under it while it's docked, edge to edge, so the page has all of it. */
export const previewBody = css({ "--app-window-padding": "0" });
export const previewAsks = css({ "alignSelf": "start", "zIndex": 1 });
