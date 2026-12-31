/**
 * theme/styles/pane-views — The pane's look (pane-views.ts draws every view in it, the Margin's look): its rows are value-rows
 * (components/value-row) in the editor's font, and its marks sit in the gutter column. Bespoke, since nothing in Web
 * Awesome lines up with the code's lines: the marks are drawn as VS Code draws its own there. All on --wa-* tokens
 * (theme/vscode maps them onto the VS Code theme); the Margin's accent is theme/styles/margin's.
 */
import { stylesheet } from "../stitches";

export const paneViewsStyles = stylesheet({
	".monaco-editor": {
		"--live-values-ran": "color-mix(in srgb, var(--wa-color-success-fill-loud) 56%, transparent)",
		"--live-values-missed": "color-mix(in srgb, var(--wa-color-danger-fill-loud) 75%, transparent)"
	},
	// A value-row in the editor's own font, as tall as its line, its buttons too; lit in the Margin's accent.
	".pane-item > value-row": {
		"--wa-font-family-code": "var(--notes-margin-code-font-family)",
		"--wa-form-control-height": "var(--notes-margin-line-height)",
		"--wa-color-brand-fill-quiet": "color-mix(in srgb, var(--margin-accent) 22%, transparent)",
		"--wa-color-brand-fill-normal": "color-mix(in srgb, var(--margin-accent) 35%, transparent)",
		"fontSize": "var(--notes-margin-code-font-size)"
	},
	// Blocks, each as tall as the line it's beside.
	".pane-item > block-stack": {
		"--block-row": "var(--notes-margin-line-height)"
	},
	// A value typed in (process.argv's Mock…): as wide as a short command line.
	".live-values-input": {
		"width": "14ch"
	},
	// Coverage's marks in the margin's gutter column (coverage.ts), shaped as VS Code's own gutter bars (theme/styles/margin):
	// green beside a line that ran, red beside one that didn't, the two striped beside one that partly ran (as its
	// coverage stripes) — and, in a high-contrast theme, a solid line rather than a fill, as its coverage does.
	".notes-margin-mark.coverage-ran": {
		"background": "var(--live-values-ran)"
	},
	".notes-margin-mark.coverage-missed": {
		"background": "var(--live-values-missed)"
	},
	".notes-margin-mark.coverage-partial": {
		"backgroundImage": "linear-gradient(45deg, var(--live-values-ran) 25%, var(--live-values-missed) 25%, var(--live-values-missed) 50%, var(--live-values-ran) 50%, var(--live-values-ran) 75%, var(--live-values-missed) 75%)",
		"backgroundSize": "6px 6px"
	},
	".hc-black .notes-margin-mark[class*=\"coverage-\"], .hc-light .notes-margin-mark[class*=\"coverage-\"]": {
		"background": "none",
		"borderLeft": "3px solid var(--wa-color-success-fill-loud)",
		"boxSizing": "border-box"
	},
	".hc-black .notes-margin-mark.coverage-missed, .hc-light .notes-margin-mark.coverage-missed": {
		"borderLeftColor": "var(--wa-color-danger-fill-loud)"
	},
	// How the last run ended short, in the gutter column: a near-square badge, centred on where its bar would be (6.5px
	// in: theme/styles/margin) and on the line, clear of the line number — beside the line it crashed on or was stopped at. The
	// mark spans the line; the badge is drawn inside it.
	".notes-margin-mark.run-crashed, .notes-margin-mark.run-stopped": {
		"left": "2px",
		"width": "9px",
		"display": "flex",
		"alignItems": "center",
		"justifyContent": "center",
		"zIndex": "1"
	},
	".notes-margin-mark.run-crashed::before, .notes-margin-mark.run-stopped::before": {
		"display": "flex",
		"alignItems": "center",
		"justifyContent": "center",
		"width": "9px",
		"height": "11px",
		"borderRadius": "var(--wa-border-radius-s)",
		"fontSize": "var(--wa-font-size-3xs)",
		"lineHeight": "var(--wa-line-height-condensed)",
		"fontWeight": "var(--wa-font-weight-bold)"
	},
	".notes-margin-mark.run-crashed::before": {
		"content": "\"\u2715\"",
		"background": "var(--wa-color-danger-fill-loud)",
		"color": "var(--wa-color-danger-on-loud)"
	},
	".notes-margin-mark.run-stopped::before": {
		"content": "\"\u25AA\"",
		"background": "var(--wa-color-warning-fill-loud)",
		"color": "var(--wa-color-warning-on-loud)"
	},
	// A pane view's item (pane-views.ts), marked by its tone: a variant's class, beside this one.
	".pane-item.toned": {
		"paddingLeft": "var(--wa-space-xs)",
		"borderLeft": "var(--wa-border-width-m) solid var(--wa-color-fill-loud)"
	}
});
