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
	".keyword": {
		"textDecoration": "underline dotted"
	},
	".feature": {
		"color": "light-dark(var(--wa-color-blue-40), var(--wa-color-blue-70))"
	},
	".decision": {
		"color": "light-dark(var(--wa-color-green-40), var(--wa-color-green-70))"
	},
	".file": {
		"color": "light-dark(var(--wa-color-purple-40), var(--wa-color-purple-70))"
	},
	".package": {
		"color": "light-dark(var(--wa-color-pink-40), var(--wa-color-pink-70))"
	},
	"wa-tooltip": {
		"--max-width": "60ch"
	},
	".record": {
		"maxHeight": "50vh",
		"overflow": "auto"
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
