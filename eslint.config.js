import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import config from "@brianjenkins94/util/eslint";
import webawesome, { utilityDeclarations } from "./packages/eslint-plugin-webawesome/src/index.ts";

// The Web Awesome components the app may use: what the theme package re-exports (packages/theme/src/components/, its
// curated catalog, D-61), and Web Awesome's whole catalog, so webawesome/known-components tells a component's tag
// from a utility class. (Web Awesome resolved as the editor's code resolves it.)
const THEME_COMPONENTS = readdirSync(new URL("packages/theme/src/components", import.meta.url)).filter((file) => file.endsWith(".ts")).map((file) => file.slice(0, -".ts".length));
// Web Awesome's installed dist/. One that doesn't resolve, as a release that moves dist/ would, throws, so the two
// rules that read its files (known-components, known-classes) are never off without a word.
const WEB_AWESOME = path.dirname(path.dirname(path.dirname(createRequire(new URL("packages/editor/package.json", import.meta.url)).resolve("@awesome.me/webawesome/dist/components/button/button.js"))));
const WEB_AWESOME_COMPONENTS = readdirSync(path.join(WEB_AWESOME, "components"));

// The class names something styles (D-61; webawesome/known-classes): Web Awesome's utilities (and the families it
// matches by prefix, `[class*='wa-stack']`) from its installed CSS, and every class the theme's Stitches styles declare
// (its surfaces' styles).
const WEB_AWESOME_STYLES = path.join(WEB_AWESOME, "styles");
const cssFiles = (folder) => readdirSync(folder, { "recursive": true }).filter((file) => String(file).endsWith(".css")).map((file) => readFileSync(path.join(folder, String(file)), "utf8"));
const classesIn = (text) => [...text.replaceAll(/\/\*[\s\S]*?\*\//gu, "").matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)].map((match) => match[1]);
// And the classes Stitches styles: a selector key in a `css({…})` / `globalCss({…})` object (`"&.open"`).
const sourceFiles = (folder) => readdirSync(folder, { "recursive": true }).filter((file) => /\.tsx?$/u.test(String(file))).map((file) => readFileSync(path.join(folder, String(file)), "utf8"));
const stitchesClasses = (text) => (/\b(?:css|globalCss|unlayeredGlobalCss|stylesheet|recipe)\(\{/u.test(text) ? [...text.matchAll(/"([^"\n]*?[&\s>~+,]?\.[_a-zA-Z][\w-]*[^"\n]*)":\s*\{/gu)].flatMap((match) => classesIn(match[1])) : []);
const KNOWN_CLASSES = [...new Set([
	...cssFiles(WEB_AWESOME_STYLES),
	...cssFiles(url.fileURLToPath(new URL("packages/theme/src", import.meta.url)))
].flatMap(classesIn).concat(sourceFiles(url.fileURLToPath(new URL("packages/theme/src", import.meta.url))).flatMap(stitchesClasses)))];
// The classes no stylesheet of ours declares that are still meant: VS Code's own (its codicons, styled by VS Code).
const KNOWN_ELSEWHERE = ["^codicon(?:-|$)"];
// What each of Web Awesome's utility classes sets (webawesome/prefer-utilities), from its installed CSS.
const WEB_AWESOME_UTILITIES = utilityDeclarations(cssFiles(path.join(WEB_AWESOME_STYLES, "utilities")));
const WEB_AWESOME_PREFIXES = [...new Set(cssFiles(path.join(WEB_AWESOME_STYLES, "utilities")).flatMap((text) => [...text.matchAll(/\[class\*=['"](wa-[a-z-]+)['"]\]/gu)].map((match) => match[1])))];

// The names of this repository's packages, which hold its features: what a component may not import (D-70).
const PACKAGES = readdirSync(new URL("packages", import.meta.url)).map((name) => new URL(`packages/${name}/package.json`, import.meta.url)).filter((file) => existsSync(file)).map((file) => JSON.parse(readFileSync(file, "utf8")).name).filter((name) => name !== "theme");

export default [
	...config,
	{
		// Web Awesome guardrails (see packages/eslint-plugin-webawesome), REPO-WIDE: reach for a `<wa-*>` component
		// when one exists, and author markup as JSX — never native elements or HTML baked into strings.
		"files": ["**/*.{ts,tsx,mjs,cjs,js}"],
		"plugins": { "webawesome": webawesome },
		"rules": {
			"webawesome/prefer-components": "error",
			"webawesome/no-html-in-strings": "error",
			"webawesome/no-css-in-strings": "error",
			"webawesome/no-inline-styles": "error",
			"webawesome/prefer-components-wrapped": "error",
			"webawesome/no-css-imports": "error",
			"webawesome/css-in-js-tokens": "error",
			"webawesome/prefer-utilities": ["error", { "utilities": WEB_AWESOME_UTILITIES }],
			"webawesome/through-theme": "error",
			"webawesome/known-components": ["error", { "allowed": THEME_COMPONENTS, "catalog": WEB_AWESOME_COMPONENTS }],
			"webawesome/known-classes": ["error", { "known": KNOWN_CLASSES, "prefixes": WEB_AWESOME_PREFIXES, "allow": KNOWN_ELSEWHERE, "wrappers": { "element": 1 } }]
		}
	},
	{
		// The ways in to Web Awesome that aren't the theme's re-exports: the theme itself, a composed component, the API's sign-in pages, which
		// bundle Web Awesome themselves (the api doesn't depend on theme: D-62), and this plugin, whose maps name
		// Web Awesome's components as data.
		"files": ["packages/theme/**", "components/app-window/**", "packages/api/pages/webawesome.ts", "packages/eslint-plugin-webawesome/**"],
		"rules": { "webawesome/through-theme": "off", "webawesome/known-components": "off", "webawesome/known-classes": "off" }
	},
	{
		// A component is designed apart from any feature (D-70). (Not elements: the page they're all on, VS Code itself, and
		// the theme's look, published from its source.)
		"files": ["components/*/{src,test}/**/*.{ts,tsx}"],
		"ignores": ["components/{collection,monaco-vscode-api,vscode-theme}/**"],
		"rules": {
			// (ESLint's own, as util's preset holds node:fs with ts/no-restricted-imports, which a second one would replace)
			"no-restricted-imports": [
				"error",
				{
					"patterns": [
						{
							"regex": `^(?:${PACKAGES.join("|")})(?:/|$)`,
							"message": "That's a feature's code, and a component is designed apart from any feature: take what it gives as attributes, slots or plain data, say what happened with an event, and have the feature's code feed it (D-70)."
						},
						{
							"regex": "^\\.\\./\\.\\./(?!collection/serve$)",
							"message": "That's outside this component. Import another component as @brianjenkins94/<name>, and the theme as theme/<part> (D-70)."
						}
					]
				}
			]
		}
	},
	{
		// The example consumer is a page outside this repository, which has Web Awesome itself, and no theme package.
		"files": ["examples/consumer/**"],
		"rules": { "webawesome/through-theme": "off" }
	},
	{
		// The theme package is where the stylesheets live: it adopts its own and Web Awesome's.
		"files": ["packages/theme/**"],
		"rules": { "webawesome/no-css-imports": "off" }
	},
	{
		// A BABLR grammar's productions are its generator methods, each named by the node it makes (`*Program()`), and
		// BABLR calls them without needing `this`.
		"files": ["packages/bablr-language-ts/lib/grammar.ts"],
		"rules": { "ts/naming-convention": "off", "ts/class-methods-use-this": "off" }
	},
	{
		// The plugin's tests hand each rule the markup it catches, as text; Playwright's give a browser the pages it loads.
		"files": ["packages/eslint-plugin-webawesome/test/**", "packages/playwright/test/**"],
		"rules": { "webawesome/no-html-in-strings": "off" }
	},
	{
		// The CSS half of the guardrails (D-61), in ESLint's CSS language (util's preset registers
		// it): every stylesheet on Web Awesome's tokens, in a layer, reading VS Code's theme only through theme/vscode, not
		// selecting Web Awesome's components, and in the theme package.
		"files": ["**/*.css"],
		"plugins": { "webawesome": webawesome },
		"rules": {
			"css/use-layers": "error",
			// Both are cosmetic where they fall short (Safari still prefixes user-select): text selection, an SVG label's halo.
			"css/use-baseline": ["error", { "allowProperties": ["user-select", "paint-order"] }],
			"webawesome/css-tokens": "error",
			"webawesome/css-no-vscode-variables": "error",
			"webawesome/css-no-wa-selectors": "error",
			"webawesome/css-only-in-theme": "error"
		}
	},
	{
		// The theme's tokens (theme/tokens): token definitions, not uses — the brand's literal ramp, and the bridge, the one
		// place --vscode-* is read for a token.
		"files": ["packages/theme/src/tokens.ts"],
		"rules": { "webawesome/css-in-js-tokens": "off" }
	},
	{
		// VS Code's document (theme/styles/workbench): overrides of VS Code's own CSS, in its own sizes and on --vscode-*
		// (D-62).
		"files": ["packages/theme/src/styles/workbench.ts"],
		"rules": { "webawesome/css-in-js-tokens": "off" }
	},
	{
		// The API's sign-in pages bundle Web Awesome themselves (the api doesn't depend on theme): their one sheet centres the
		// card (D-62).
		"files": ["packages/api/public/sign-in.css"],
		"rules": { "webawesome/css-only-in-theme": "off" }
	},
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
		"ignores": ["**/dist/**", "**/demo/**", "**/*.md", "packages/api/public/webawesome.js", "packages/api/public/webawesome.css"]
	}
];
