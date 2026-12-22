/**
 * theme/styles/account — Your account (packages/account/src/account.tsx): the authenticator app's QR code, recovery codes and monospace text —
 * on --wa-* tokens. Its code forms align with wa-align-items-end, its quiet text is wa-color-text-quiet.
 */
import { stylesheet } from "../stitches";

export const accountStyles = stylesheet({
	".account-mono": {
		"fontFamily": "var(--wa-font-family-code)"
	},
	// Dark on light, its margin too, whatever the theme: a phone's camera reads no other.
	".account-qr": {
		"padding": "var(--wa-space-m)",
		"background": "var(--wa-color-gray-95)",
		"color": "var(--wa-color-gray-05)"
	},
	".account-recovery": {
		"display": "grid",
		"gridTemplateColumns": "repeat(2, max-content)",
		"gap": "var(--wa-space-2xs) var(--wa-space-l)"
	},
	// The editor shows it in a dialog (its shell/account-dialog.tsx): wide enough for the QR code beside its text.
	".account-dialog": {
		"--width": "38rem"
	},
	// There, without Web Awesome's native styles (the editor loads its theme and utilities only): the table's spacing.
	".account-dialog td": {
		"padding": "var(--wa-space-3xs) var(--wa-space-l) var(--wa-space-3xs) 0"
	}
});
