import config from "@brianjenkins94/util/eslint";

export default [
	...config,
	{
		// `void promise;` is how this repo says "fired on purpose, not awaited" — what no-floating-promises asks for.
		"files": ["**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
		"rules": {
			"no-void": [
				"warn",
				{ "allowAsStatement": true }
			]
		}
	},
	{
		"ignores": ["**/dist/**", "**/*.md"]
	}
];
