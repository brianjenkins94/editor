/**
 * theme/styles/admin — The admin app's own few rules (packages/admin); everything else is Web Awesome's: its themes, utilities (layout,
 * alignment, wa-link-plain, wa-text-truncate) and native table styles. Left here: sizes, the navigation's links, the
 * page's padding, tables' scrolling and monospace text — on --wa-* tokens. The app
 * imports Web Awesome's stylesheet first, so `app` is declared after its layers.
 */
import { stylesheet } from "../stitches";

export const adminStyles = stylesheet({
	".auth-screen": {
		"minHeight": "100vh"
	},
	".auth-card": {
		"width": "100%",
		"maxWidth": "24rem"
	},
	".stats": {
		"--min-column-size": "14rem"
	},
	".pair": {
		"--min-column-size": "24rem"
	},
	"nav[slot=\"navigation\"] a": {
		"padding": "var(--wa-space-xs) var(--wa-space-s)",
		"borderRadius": "var(--wa-border-radius-m)"
	},
	"nav[slot=\"navigation\"] a.active": {
		"background": "var(--wa-color-brand-fill-quiet)",
		"color": "var(--wa-color-brand-on-quiet)",
		"fontWeight": "var(--wa-font-weight-semibold)"
	},
	"main": {
		"padding": "var(--wa-space-l)"
	},
	".table": {
		"overflowX": "auto"
	},
	".table th, .table td": {
		"whiteSpace": "nowrap"
	},
	".mono": {
		"fontFamily": "var(--wa-font-family-code)"
	},
	".agent": {
		"maxWidth": "40ch"
	}
});
