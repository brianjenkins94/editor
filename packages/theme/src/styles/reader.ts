// theme/styles/reader: the session reader's marks (packages/debug-mcp/src/reader/page), a highlighter and a grey pencil.
import { stylesheet } from "../stitches";

export const readerStyles = stylesheet({
	".reader": {
		"maxWidth": "80ch",
		"margin": "0 auto",
		"padding": "var(--wa-space-l)"
	},
	".sentence": {
		"cursor": "pointer"
	},
	".highlighted": {
		"background": "var(--wa-color-warning-fill-normal)",
		"boxDecorationBreak": "clone"
	},
	".dimmed": {
		"opacity": "0.5"
	},
	".reason": {
		"color": "var(--wa-color-text-quiet)",
		"fontFamily": "var(--wa-font-family-code)"
	},
	".level-1": {
		"paddingInlineStart": "var(--wa-space-l)"
	},
	".level-2": {
		"paddingInlineStart": "var(--wa-space-2xl)"
	},
	".level-3": {
		"paddingInlineStart": "var(--wa-space-3xl)"
	},
	".meter": {
		"width": "100%",
		"height": "var(--wa-space-xs)"
	},
	".meter-highlighted": {
		"fill": "var(--wa-color-warning-fill-normal)"
	},
	".meter-plain": {
		"fill": "var(--wa-color-text-quiet)"
	},
	".meter-dimmed": {
		"fill": "var(--wa-color-neutral-fill-normal)"
	}
});
