// The side-by-side diff (components/diff-view): its grid has no Web Awesome component. All on Web Awesome's tokens, so it
// follows light and dark.
import { stylesheet } from "../stitches";

export const diffViewStyles = stylesheet({
	".sxs-wrap": {
		"minHeight": "100%"
	},
	// Before | after, sharing one grid so a row's height is the taller of its two cells
	// (that's what keeps alignment under word wrap). Each line is a subgrid item = number gutter + wrapped code.
	// Number gutters are `auto` (content-sized), not a fixed width: each holds a fold chevron slot + the pick toggle +
	// the line number, so a fixed gutter clips the number once folds appear or line numbers reach 3–4 digits.
	".sxs": {
		"display": "grid",
		"paddingBottom": "var(--wa-space-xs)",
		"gridTemplateColumns": "minmax(0, 1fr) auto 14px auto minmax(0, 1fr)",
		"fontFamily": "var(--wa-font-family-code)",
		"lineHeight": "var(--wa-line-height-normal)"
	},
	// Center gutter bar (GitHub-Desktop split view): one per change hunk, spanning its rows, toggles the WHOLE change.
	// Its fill is a deeper brand tone than the number gutters' (GitHub-Desktop style).
	".sxs-hunk": {
		"gridColumn": "3",
		"margin": "0",
		"border": "0",
		"padding": "var(--wa-space-3xs) 0 0",
		"cursor": "pointer",
		"lineHeight": "var(--wa-line-height-condensed)",
		"background": "var(--wa-color-neutral-fill-quiet)",
		"color": "transparent"
	},
	".sxs-hunk:hover": {
		"background": "var(--wa-color-neutral-fill-normal)",
		"color": "var(--wa-color-text-quiet)"
	},
	".sxs-hunk.all": {
		"background": "var(--wa-color-brand-fill-normal)",
		"color": "var(--wa-color-brand-on-normal)"
	},
	".sxs-hunk.partial": {
		"background": "var(--wa-color-brand-fill-quiet)",
		"color": "var(--wa-color-brand-on-quiet)"
	},
	// Both number gutters hug the centre bar; a SELECTED changed line fills its gutter cell with the brand colour.
	".sxs-num": {
		"padding": "0 var(--wa-space-2xs)",
		"userSelect": "none",
		"whiteSpace": "nowrap"
	},
	".sxs-lineno": {
		"marginLeft": "auto",
		"fontVariantNumeric": "tabular-nums"
	},
	".sxs-fold-slot": {
		"flex": "none",
		"width": "11px"
	},
	".sxs-num.sel": {
		"background": "var(--wa-color-brand-fill-loud)"
	},
	".sxs-num.sel, .sxs-num.sel .sxs-lineno, .sxs-num.sel .sxs-fold": {
		"color": "var(--wa-color-brand-on-loud)"
	},
	// order: -1 places the pick checkmark LEFT of the fold chevron; an empty slot on context rows just reserves width.
	".sxs-pick": {
		"order": "-1",
		"flex": "none",
		"width": "12px",
		"height": "17px",
		"border": "0",
		"padding": "0",
		"cursor": "pointer",
		"lineHeight": "var(--wa-line-height-condensed)",
		"background": "transparent",
		"color": "inherit"
	},
	".sxs-pick-empty": {
		"pointerEvents": "none"
	},
	".sxs-line:hover .sxs-num:not(.sel) button.sxs-pick": {
		"color": "var(--wa-color-text-quiet)",
		"outline": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)",
		"outlineOffset": "calc(-1 * var(--wa-border-width-s))"
	},
	".sxs-code": {
		"padding": "0 var(--wa-space-s)",
		"minWidth": "0",
		"whiteSpace": "pre-wrap",
		"overflowWrap": "anywhere"
	},
	".sxs-empty": {
		"background": "var(--wa-color-surface-lowered)"
	},
	".sxs-fold": {
		"border": "0",
		"padding": "0",
		"background": "none",
		"cursor": "pointer",
		"lineHeight": "var(--wa-line-height-normal)"
	},
	".sxs-fold:hover": {
		"color": "var(--wa-color-text-normal)"
	},
	// A folded row shows `{ ⋯ }`. InnerLine emits a trailing newline that `pre-wrap` would break onto its own line, so a
	// folded row uses `white-space: normal` (collapsing that newline) and renders the code inline, so the mark flows
	// right after the opening brace and still wraps on-screen for a long signature. Indent comes from the cell's
	// margin-left.
	".sxs-code.folded, .sxs-code.folded > div": {
		"whiteSpace": "normal"
	},
	".sxs-code.folded > div": {
		"display": "inline"
	},
	".sxs-folded-mark": {
		"padding": "0 var(--wa-space-2xs)",
		"cursor": "pointer",
		"whiteSpace": "nowrap"
	},
	".sxs-folded-mark:hover": {
		"background": "var(--wa-color-neutral-fill-quiet)",
		"color": "var(--wa-color-text-normal)"
	},
	".sxs-gap": {
		"gridColumn": "1 / span 5",
		"padding": "var(--wa-space-3xs) var(--wa-space-s)",
		"textAlign": "left",
		"cursor": "pointer",
		"font": "inherit",
		"border": "0",
		"borderBlock": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)",
		"background": "var(--wa-color-neutral-fill-quiet)"
	},
	".sxs-gap:hover": {
		"background": "var(--wa-color-neutral-fill-normal)",
		"color": "var(--wa-color-text-normal)"
	},
	// The right-click menu's trigger: the point that was clicked (its left and top set where it opens).
	".sxs-menu": {
		"position": "fixed"
	},
	// The change as text, where its code can't be colored.
	".sxs-plain": {
		"padding": "var(--wa-space-2xs) 0",
		"fontFamily": "var(--wa-font-family-code)",
		"lineHeight": "var(--wa-line-height-normal)"
	},
	// (its variant's class gives the colors, Web Awesome's own)
	".sxs-plain-row": {
		"padding": "0 var(--wa-space-s)",
		"whiteSpace": "pre-wrap",
		"background": "var(--wa-color-fill-quiet)",
		"color": "var(--wa-color-on-quiet)"
	}
});
