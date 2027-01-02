import { recipe } from "../stitches";

// What the composed components need that Web Awesome has no class for.

// Text in its variant's color, beside the variant's class (`wa-danger`).
export const variantText = recipe({ "color": "var(--wa-color-on-quiet)" });

// A panel a toolbar's button opens: as wide whatever's in it.
export const toolbarPanel = recipe({
	"width": "300px",
	"maxWidth": "80vw",
	"variants": {
		"wide": {
			"true": { "width": "30rem" }
		}
	}
});

// (the panel says how wide it is, not Web Awesome's own limit)
export const popoverWidth = recipe({ "--max-width": "none" });

// A line that says what's going on: as wide whatever it says, its words from its start, a thin bar under it while it's
// partway.
export const activityWidth = recipe({
	"width": "26rem",
	"maxWidth": "80vw",
	"minWidth": "0",
	"& wa-button::part(label)": { "flex": "1 1 0", "minWidth": "0", "textAlign": "start" },
	"& wa-progress-bar": { "--track-height": "2px" },
	"&:not([progress]) wa-progress-bar": { "visibility": "hidden" }
});

// What someone said: as wide as it needs, and never the whole line, so whose it is shows.
export const bubble = recipe({
	"& > wa-callout": { "maxWidth": "80%" }
});

// A picture and a bar as small as the words they go with.
export const slight = recipe({
	"& wa-avatar": { "--size": "var(--wa-form-control-height)" },
	"& wa-progress-bar": { "--track-height": "var(--wa-space-2xs)" }
});

// A conversation, as tall as its room, and the way back to its end.
export const conversation = recipe({
	"height": "100%",
	"overflowY": "auto",
	"& > [data-newest]": { "position": "sticky", "bottom": "0" }
});

// A pane: its title's line, a body that scrolls and a footer, whatever order they're given in. What it's given stays its
// own child, placed by its slot, so a framework's nodes stay where it put them.
export const paneGrid = recipe({
	"display": "grid",
	"flex": "1 1 0",
	"height": "100%",
	"gridTemplate": "auto minmax(0, 1fr) auto / auto minmax(0, 1fr) auto",
	"&[hidden]": { "display": "none" },
	"& > :not([slot], [data-title])": { "gridArea": "2 / 1 / 3 / -1", "overflow": "auto" },
	"&[padded] > :not([slot], [data-title])": { "padding": "var(--wa-space-2xs) var(--wa-space-s)" },
	"& > [data-title]": { "gridArea": "1 / 2", "padding": "var(--wa-space-2xs) var(--wa-space-s)" },
	"& > [slot='start']": { "gridArea": "1 / 1", "paddingInlineStart": "var(--wa-space-s)", "alignSelf": "center" },
	"& > [slot='actions']": { "gridArea": "1 / 3", "paddingInlineEnd": "var(--wa-space-xs)" },
	"& > [slot='footer']": { "gridArea": "3 / 1 / 4 / -1", "padding": "var(--wa-space-s)", "background": "var(--wa-color-surface-raised)" }
});

// A row of a list that's clicked to open what it names, the one that's open marked.
export const listRow = recipe({
	"padding": "var(--wa-space-3xs) var(--wa-space-s)",
	"cursor": "pointer",
	"&:hover": { "background": "var(--wa-color-neutral-fill-quiet)" },
	"&[current]": { "background": "var(--wa-color-brand-fill-quiet)" },
	// (on its hover, its focus or while it's open: not the pointer's alone, so a keyboard or a touch reaches it too)
	"&:not(:hover, :focus-within, [current]) [data-on-hover]": { "visibility": "hidden" }
});

// A path cut short from its start (…/deep/file.ts), in a <bdi dir="ltr">, or its neutral characters are reordered.
export const pathText = recipe({ "flex": "1 1 0", "direction": "rtl", "textAlign": "left" });

// A line that opens, its arrow beside its first line, whatever's under that: both as tall as a badge at the line's end, in
// any font.
export const openingLine = recipe({
	"&::part(icon)": { "alignSelf": "start", "height": "1.5em" },
	"& > [slot='summary'] > :first-child": { "minHeight": "1.5em" }
});

// A heading, what's at its end, and what's under both, whatever order they're given in.
export const headingGrid = recipe({
	"display": "grid",
	"gridTemplateColumns": "1fr auto",
	"columnGap": "var(--wa-space-s)",
	"& > *": { "gridArea": "2 / 1 / 3 / -1" },
	"& > [data-heading]": { "gridArea": "1 / 1" },
	"& > [slot='actions']": { "gridArea": "1 / 2" }
});

// A table's cells and the lines between its rows, where Web Awesome's native styles aren't loaded, as in the editor (D-65).
export const tableLines = recipe({
	"& table": { "borderCollapse": "collapse", "width": "100%" },
	"& :is(tbody tr, tfoot)": { "borderBlockStart": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)" },
	"& :is(tfoot, tr[data-picked])": { "background": "var(--wa-color-neutral-fill-quiet)" },
	"& :is(td, th)": { "padding": "var(--wa-space-xs) var(--wa-space-s)", "textAlign": "start" },
	"& :is([data-number], [data-end])": { "textAlign": "end" },
	"& [data-pick]": { "width": "0" },
	"variants": {
		"boxed": {
			"true": { "border": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)" }
		}
	}
});

// A line's values, in the code's type and as tall as its line: columns are measured in characters, as code is.
export const valueRow = recipe({
	"whiteSpace": "pre",
	"fontFamily": "var(--wa-font-family-code)",
	"& > [data-part]": { "flex": "none", "overflow": "hidden", "textOverflow": "ellipsis" },
	"& > [data-part='lead']": { "padding": "0 var(--wa-space-3xs)" },
	"& > [data-part='label']": { "boxSizing": "content-box", "paddingInlineEnd": "1ch", "color": "var(--code-value-name)" },
	"& > [data-part='lead'] + [data-part='label']": { "marginInlineStart": "1ch" },
	"& > [data-part='value']": { "flex": "0 1 auto" },
	"& > [data-part='cells']": { "boxSizing": "content-box", "paddingInline": "1ch", "borderInlineStart": "var(--wa-border-width-s) solid var(--wa-color-surface-border)" },
	"& > [role='button']": { "cursor": "pointer" },
	"& > [data-lit]": { "background": "var(--wa-color-brand-fill-quiet)" },
	"& > [data-picked]": { "background": "var(--wa-color-brand-fill-normal)" },
	"& > [data-kind='string']": { "color": "var(--code-value-string)" },
	"& > [data-kind='number']": { "color": "var(--code-value-number)" },
	"& > [data-kind='boolean']": { "color": "var(--code-value-boolean)" },
	"& > [data-kind='set']": { "color": "var(--wa-color-orange-60)" },
	"& > :is([data-kind='branch'], [data-kind='skip'])": { "fontStyle": "italic" },
	"&[open] > [data-part]": { "whiteSpace": "pre-wrap", "overflowWrap": "anywhere" },
	"& > :not([data-part])": { "marginInlineStart": "1ch", "whiteSpace": "normal", "fontFamily": "var(--wa-font-family-body)" },
	"&:not(:hover, :focus-within, [open]) > [slot='actions']": { "visibility": "hidden" }
});

// Boxes in columns and the links between them, in SVG, whose text is filled in its color.
export const boxDiagram = recipe({
	"display": "block",
	"overflowX": "auto",
	"& text": { "fill": "currentColor" },
	"& [data-line]": { "fontFamily": "var(--wa-font-family-code)" },
	"& [role='button']": { "cursor": "pointer" },
	"& rect": { "fill": "var(--wa-color-surface-raised)", "stroke": "var(--wa-color-surface-border)" },
	"& [aria-pressed='true'] rect": { "stroke": "var(--wa-color-brand-border-loud)" },
	"& path": { "stroke": "var(--wa-color-neutral-border-loud)" }
});

// What a whole is made of, in SVG stretched to its room.
export const shareBar = recipe({
	"& svg": { "display": "block", "width": "100%", "height": "var(--wa-space-xs)" },
	"& rect": { "fill": "var(--wa-color-fill-normal)" },
	"& rect[data-loud]": { "fill": "var(--wa-color-border-loud)" }
});

// A page under its address, on a browser page's own background (a frame is transparent), and what's docked under it.
export const browserFrame = recipe({
	"minHeight": 0,
	"& > iframe": { "border": 0, "width": "100%" },
	"& > [data-page]": { "flex": "1 1 auto", "minHeight": 0, "background": "Canvas" },
	"& > :not([data-page], inline-form, action-callout)": { "flex": "0 0 45%", "minHeight": 0, "borderBlockStart": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)" }
});
