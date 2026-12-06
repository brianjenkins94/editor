import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as url from "node:url";
import config from "@brianjenkins94/util/eslint";
import webawesome from "./packages/eslint-plugin-webawesome/src/index.js";

// The Web Awesome components the app may use: what the theme package re-exports (packages/theme/src/components/, its
// curated catalog, packages/theme/README.md, *Only through the theme*), and Web Awesome's whole catalog, so webawesome/known-components tells a component's tag
// from a utility class. (Web Awesome resolved as the editor's code resolves it.)
const THEME_COMPONENTS = readdirSync(new URL("packages/theme/src/components", import.meta.url)).filter((file) => file.endsWith(".js")).map((file) => file.slice(0, -".js".length));
// Web Awesome's installed dist/ — or none where it isn't installed: in the editor, which serves a registry package from
// the CDN as it's used, so none is on disk. There the two rules that read its files (known-components, known-classes)
// are off, and every other rule applies.
const WEB_AWESOME = (() => {
	try {
		return path.dirname(path.dirname(path.dirname(createRequire(new URL("packages/editor/package.json", import.meta.url)).resolve("@awesome.me/webawesome/dist/components/button/button.js"))));
	} catch {
		return undefined;
	}
})();
const WEB_AWESOME_COMPONENTS = WEB_AWESOME === undefined ? [] : readdirSync(path.join(WEB_AWESOME, "components"));

// The class names something styles (packages/theme/README.md, *Class names, a closed set*; webawesome/known-classes): Web Awesome's utilities (and the families it
// matches by prefix, `[class*='wa-stack']`) from its installed CSS, and every class the theme's Stitches styles declare
// (its surfaces' styles).
const WEB_AWESOME_STYLES = WEB_AWESOME === undefined ? undefined : path.join(WEB_AWESOME, "styles");
const cssFiles = (folder) => readdirSync(folder, { "recursive": true }).filter((file) => String(file).endsWith(".css")).map((file) => readFileSync(path.join(folder, String(file)), "utf8"));
const classesIn = (text) => [...text.replaceAll(/\/\*[\s\S]*?\*\//gu, "").matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)].map((match) => match[1]);
// And the classes Stitches styles: a selector key in a `css({…})` / `globalCss({…})` object (`"&.open"`).
const sourceFiles = (folder) => readdirSync(folder, { "recursive": true }).filter((file) => /\.tsx?$/u.test(String(file)) && !String(file).includes("node_modules")).map((file) => readFileSync(path.join(folder, String(file)), "utf8"));
const stitchesClasses = (text) => (/\b(?:css|globalCss|unlayeredGlobalCss|stylesheet|recipe)\(\{/u.test(text) ? [...text.matchAll(/"([^"\n]*?[&\s>~+,]?\.[_a-zA-Z][\w-]*[^"\n]*)":\s*\{/gu)].flatMap((match) => classesIn(match[1])) : []);
const KNOWN_CLASSES = WEB_AWESOME_STYLES === undefined ? [] : [...new Set([
	...cssFiles(WEB_AWESOME_STYLES),
	...cssFiles(url.fileURLToPath(new URL("packages/theme/src", import.meta.url)))
].flatMap(classesIn).concat(["packages/editor", "packages/theme/src"].flatMap((folder) => sourceFiles(url.fileURLToPath(new URL(folder, import.meta.url)))).flatMap(stitchesClasses)))];
// The classes no stylesheet of ours declares that are still meant: VS Code's own (its codicons, styled by VS Code).
const KNOWN_ELSEWHERE = [
	"^codicon(?:-|$)",
	"^table$" // TODO: The account page's table, styled by the admin app's (theme/styles/admin.ts): drop this when it's back.
];
const WEB_AWESOME_PREFIXES = WEB_AWESOME_STYLES === undefined ? [] : [...new Set(cssFiles(path.join(WEB_AWESOME_STYLES, "utilities")).flatMap((text) => [...text.matchAll(/\[class\*=['"](wa-[a-z-]+)['"]\]/gu)].map((match) => match[1])))];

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
			"webawesome/through-theme": "error",
			...WEB_AWESOME === undefined ? {} : {
				"webawesome/known-components": ["error", { "allowed": THEME_COMPONENTS, "catalog": WEB_AWESOME_COMPONENTS }],
				"webawesome/known-classes": ["error", { "known": KNOWN_CLASSES, "prefixes": WEB_AWESOME_PREFIXES, "allow": KNOWN_ELSEWHERE, "wrappers": { "element": 1 } }]
			}
		}
	},
	{
		// The ways in to Web Awesome that aren't the theme's re-exports: the theme itself, a composed component, the API's sign-in pages, which
		// bundle Web Awesome themselves (the api doesn't depend on theme: packages/theme/README.md, *Outside the rules*), and this plugin, whose maps name
		// Web Awesome's components as data.
		"files": ["packages/theme/**", "components/app-window/**", "packages/api/scripts/webawesome.ts", "packages/eslint-plugin-webawesome/**"],
		"rules": { "webawesome/through-theme": "off", "webawesome/known-components": "off", "webawesome/known-classes": "off" }
	},
	{
		// The theme package is where the stylesheets live: it adopts its own and Web Awesome's.
		"files": ["packages/theme/**"],
		"rules": { "webawesome/no-css-imports": "off" }
	},
	{
		// silo's history tests hand its analysis a shell.tsx as text: the <wa-button> in it is code under test, not markup.
		"files": ["packages/silo/src/history.ts"],
		"rules": { "webawesome/no-html-in-strings": "off" }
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
		// The CSS half of the guardrails (packages/theme/README.md, *The four lint gaps*), in ESLint's CSS language (util's preset registers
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
		// The API's sign-in pages bundle Web Awesome themselves (the api doesn't depend on theme): their one sheet centres the
		// card (packages/theme/README.md, *Outside the rules*).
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
