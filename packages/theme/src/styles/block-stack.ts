import { recipe } from "../stitches";

// Blocks that hold one another (components/block-stack), which Web Awesome has nothing for: each as tall as its row, so a
// stack can be level with the lines beside it. Lines are shadows, since a border would take room from the row.
export const blockStack = recipe({
	"--block-row": "2rem",
	"--block-library": "11rem",
	"--wa-form-control-height": "calc(var(--block-row) - 2 * var(--wa-space-3xs))",
	"display": "block",
	"position": "relative",
	"containerType": "inline-size",
	"userSelect": "none",
	"whiteSpace": "nowrap",
	"& :is([data-block], [data-entry], [data-ghost])": {
		"boxShadow": "inset 0 0 0 var(--wa-border-width-s) var(--wa-color-border-normal)",
		"background": "var(--wa-color-fill-quiet)",
		"color": "var(--wa-color-on-quiet)"
	},
	"& :is([data-head], [data-foot], [data-entry], [data-ghost])": { "height": "var(--block-row)", "paddingInline": "var(--wa-space-2xs)" },
	"& [data-body]": { "paddingInline": "var(--wa-space-m) var(--wa-space-3xs)" },
	"& :is([data-grip], [data-entry])": { "cursor": "grab", "touchAction": "none" },
	"& [data-dragged]": { "opacity": "0.4" },
	"& [data-head]:not(:hover, :focus-within) > [data-acts]": { "visibility": "hidden" },
	"& [data-block]:focus > [data-head] > [data-acts]": { "visibility": "visible" },
	"& [data-ghost]": { "position": "absolute", "pointerEvents": "none", "zIndex": "2" },
	"& [data-place]": { "position": "absolute", "height": "var(--wa-space-3xs)", "background": "var(--wa-color-brand-fill-loud)", "pointerEvents": "none", "zIndex": "1" },
	// Beside the blocks where there's room for both; without, what's in it comes from each place's own menu.
	"& [data-library]": { "position": "absolute", "insetInlineEnd": "0", "width": "var(--block-library)" },
	"@container (max-width: 32rem)": {
		"& [data-library]": { "display": "none" }
	},
	"@container (min-width: 32rem)": {
		"& [data-library]:not(:empty) + [data-blocks]": { "marginInlineEnd": "calc(var(--block-library) + var(--wa-space-m))" }
	}
});
