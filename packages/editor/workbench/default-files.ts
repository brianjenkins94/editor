export const FALLTHROUGH_DEFAULTS = new Set(["tsconfig.json", "jsconfig.json"]);
export const ESLINT_CONFIGS = ["eslint.config.js", "eslint.config.mjs"];

// The files every workspace starts with that a repository may have its own of.
export const OVERRIDABLE_DEFAULTS = new Set([
	...FALLTHROUGH_DEFAULTS,
	...ESLINT_CONFIGS,
	".gitignore"
]);
