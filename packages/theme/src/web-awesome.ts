/**
 * What the components need from Web Awesome, derived from Web Awesome (scripts/web-awesome.mjs: generated, don't edit):
 * its layer order, the default of each token a component reads, and each element's native counterpart.
 */
export const layers = "@layer wa-native, wa-base, wa-utilities, wa-color-palette, wa-color-variant, wa-theme, wa-theme-dimension, wa-theme-overrides;";

export const tokens: Readonly<Record<string, string>> = {
	"--wa-color-surface-default": "white",
	"--wa-color-text-normal": "#1b1d26",
	"--wa-font-family-body": "ui-sans-serif, system-ui, sans-serif"
};

export const natives = {
	"wa-button": "button",
	"wa-details": "details",
	"wa-dialog": "dialog",
	"wa-divider": "hr",
	"wa-input": "input",
	"wa-option": "option",
	"wa-progress-bar": "progress",
	"wa-progress-ring": "meter",
	"wa-select": "select",
	"wa-textarea": "textarea"
} as const;
