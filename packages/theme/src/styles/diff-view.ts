// The side-by-side diff (components/diff-view): its grid has no Web Awesome component. All on Web Awesome's tokens, so it
// follows light and dark.
import { stylesheet } from "../stitches";

export const diffViewStyles = stylesheet({
	".sxs, .sxs-plain": {
		"fontFamily": "var(--wa-font-family-code)",
		"lineHeight": "var(--wa-line-height-normal)"
	},
	// Before | after, sharing one grid so a row's height is the taller of its two cells, which keeps them beside each other
	// however their code wraps. Each line is a subgrid of its number and its code, and between the sides is a bar per change.
	".sxs": {
		"display": "grid",
		"gridTemplateColumns": "minmax(0, 1fr) auto auto auto minmax(0, 1fr)"
	},
	// (a line's own controls are plain buttons: a long diff has thousands, and each wa-button is a shadow tree)
	".sxs :where(button)": {
		"all": "unset",
		"cursor": "pointer"
	},
	".sxs button:focus-visible": {
		"outline": "var(--wa-focus-ring)"
	},
	".sxs-hunk::part(base)": {
		"alignItems": "start",
		"height": "100%",
		"padding": "0 var(--wa-space-3xs)"
	},
	".sxs-line": {
		"display": "grid",
		"gridTemplateColumns": "subgrid"
	},
	// (its variant's class gives the color)
	".sxs-changed": {
		"background": "var(--wa-color-fill-quiet)"
	},
	".sxs-num": {
		"padding": "0 var(--wa-space-2xs)",
		"userSelect": "none"
	},
	".sxs-num.sel": {
		"background": "var(--wa-color-brand-fill-loud)",
		"color": "var(--wa-color-brand-on-loud)"
	},
	".sxs-code": {
		"padding": "0 var(--wa-space-s)",
		"whiteSpace": "pre-wrap",
		"overflowWrap": "anywhere"
	},
	// (a line's own newline, kept, would put a folded one's mark under it)
	".sxs-code.folded, .sxs-code.folded > div": {
		"whiteSpace": "normal"
	},
	".sxs-code.folded > div": {
		"display": "inline"
	},
	".sxs-empty": {
		"background": "var(--wa-color-surface-lowered)"
	},
	// The right-click menu's trigger: the point that was clicked (its left and top set where it opens).
	".sxs-menu": {
		"position": "fixed"
	}
});
