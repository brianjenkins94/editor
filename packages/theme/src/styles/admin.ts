/**
 * theme/styles/admin — The admin app's own few rules (packages/admin); everything else is Web Awesome's: its themes, utilities (layout,
 * alignment, wa-link-plain, wa-text-truncate) and native table styles. Left here: sizes, the navigation's links and the
 * page's padding — on --wa-* tokens. The app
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
	"main": {
		"padding": "var(--wa-space-l)"
	},
	".agent": {
		"maxWidth": "40ch"
	}
});
