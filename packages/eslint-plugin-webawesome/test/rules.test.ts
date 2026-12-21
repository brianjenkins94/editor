/**
 * Each rule catches what it's for, and leaves what the app should write instead: run over a line of each by ESLint itself,
 * as eslint.config.js runs it.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";

import plugin, { utilityDeclarations } from "../src/index";

// (ESLint, and its CSS language, where util's preset, which eslint.config.js extends, has them)
const fromPreset = createRequire(createRequire(import.meta.url).resolve("@brianjenkins94/util/eslint"));
const { Linter } = fromPreset("eslint");
const css = fromPreset("@eslint/css").default;
const linter = new Linter();

// Web Awesome's utilities, from its installed stylesheets, as eslint.config.js reads them for prefer-utilities.
const UTILITIES_CSS = path.join(path.dirname(createRequire(new URL("../../editor/package.json", import.meta.url)).resolve("@awesome.me/webawesome/dist/styles/utilities.css")), "utilities");
const UTILITIES = utilityDeclarations(fs.readdirSync(UTILITIES_CSS).filter((file) => file.endsWith(".css")).map((file) => fs.readFileSync(path.join(UTILITIES_CSS, file), "utf8")));

/** What `rule` says of `code`: its messages' ids. */
function said(rule, code, options = [], language = "js", filename = `sample.${language === "css"
	? "css"
	: "jsx"}`) {
	const config = language === "css"
		? {
				"files": ["**/*.css"],
				"plugins": { "webawesome": plugin, "css": css },
				"language": "css/css",
				"rules": {
					[`webawesome/${rule}`]: ["error", ...options]
				}
			}
		: {
				"files": ["**/*.jsx"],
				"plugins": { "webawesome": plugin },
				"languageOptions": {
					"parserOptions": {
						"ecmaFeatures": { "jsx": true }
					}
				},
				"rules": {
					[`webawesome/${rule}`]: ["error", ...options]
				}
			};
	const messages = linter.verify(code, [config], { "filename": filename });

	assert.deepEqual(messages.filter(({ fatal }) => fatal), [], code);

	return messages.map(({ messageId }) => messageId);
}

const RULES: Record<string, { "rule"?: string; "bad": string[]; "good": string[]; "options"?: unknown[]; "language"?: string; "filename"?: string }> = {
	"prefer-components": {
		"bad": ["const a = <button>Go</button>;", "document.createElement(\"input\");"],
		"good": ["const a = <wa-button>Go</wa-button>;", "const a = <div />;", "document.createElement(\"div\");"]
	},
	"prefer-components-wrapped": {
		"bad": ["function html(tag) { return document.createElement(tag); } html(\"button\");"],
		"good": ["function html(tag) { return document.createElement(tag); } html(\"section\");"]
	},
	"no-html-in-strings": {
		"bad": ["const markup = \"<div class='a'>hello</div>\";", "element.innerHTML = `<p>hello</p>`;"],
		"good": ["const a = <div>hello</div>;", "const compare = \"a < b\";"]
	},
	// (in pieces, so this isn't caught itself)
	"no-css-in-strings": {
		"bad": [
			[
				"style.textContent = \".a {",
				"color:",
				"red;",
				"margin:",
				"0; }\";"
			].join(" ")
		],
		"good": ["const name = \"wa-stack\";"]
	},
	"no-inline-styles": {
		"bad": ["const a = <div style=\"color: red\" />;", "element.style.color = \"red\";", "element.setAttribute(\"style\", \"color: red\");"],
		"good": ["const a = <div class=\"wa-stack\" />;"]
	},
	"no-css-imports": {
		"bad": ["import \"./shell.css\";"],
		"good": ["import \"theme\";"]
	},
	"css-in-js-tokens": {
		"bad": ["import { css } from \"theme/stitches\"; css({ \"color\": \"#ff0000\" });", "import { css } from \"theme/stitches\"; css({ \"&:hover\": { \"fontSize\": \"13px\" } });"],
		"good": ["import { css } from \"theme/stitches\"; css({ \"color\": \"var(--wa-color-text-normal)\" });", "css({ \"color\": \"#ff0000\" });"]
	},
	// (a surface's styles, where ../stitches is the theme's and ./stitches would be some other module)
	"css-in-js-tokens:surface": {
		"rule": "css-in-js-tokens",
		"filename": "packages/theme/src/styles/sample.jsx",
		"bad": ["import { css } from \"../stitches\"; css({ \"color\": \"#ff0000\" });"],
		"good": ["import { css } from \"./stitches\"; css({ \"color\": \"#ff0000\" });"]
	},
	// (each caught one is a class that does what its declarations did; a layout class that would bring a gap or wrapping
	// the object doesn't have, or a state a class can't follow, is left)
	"prefer-utilities": {
		"options": [{ "utilities": UTILITIES }],
		"bad": [
			"import { css } from \"theme/stitches\"; css({ \"display\": \"grid\", \"gap\": \"var(--wa-space-s)\" });",
			"import { css } from \"theme/stitches\"; css({ \"display\": \"flex\", \"flexDirection\": \"column\", \"gap\": \"var(--wa-space-xs)\" });",
			"import { stylesheet } from \"theme/stitches\"; stylesheet({ \".gp-path\": { \"overflow\": \"hidden\", \"textOverflow\": \"ellipsis\", \"whiteSpace\": \"nowrap\" } });"
		],
		"good": [
			"import { css } from \"theme/stitches\"; css({ \"display\": \"flex\" });",
			"import { css } from \"theme/stitches\"; css({ \"gap\": \"var(--wa-space-s)\" });",
			"import { css } from \"theme/stitches\"; css({ \"&:hover\": { \"color\": \"var(--wa-color-text-quiet)\" } });",
			"import { css } from \"theme/stitches\"; css({ \"position\": \"fixed\" });",
			"import { stylesheet } from \"theme/stitches\"; stylesheet({ \"body\": { \"color\": \"var(--wa-color-text-normal)\" } });",
			"import { css } from \"theme/stitches\"; css({ \"font\": \"inherit\", \"fontSize\": \"var(--wa-font-size-xs)\" });",
			"import { stylesheet } from \"theme/stitches\"; stylesheet({ \".notes-margin-group.lit .notes-margin-group-label\": { \"color\": \"var(--wa-color-text-normal)\" } });"
		]
	},
	"through-theme": {
		"bad": ["import \"@awesome.me/webawesome/dist/components/button/button.js\";", "import { createStitches } from \"@stitches/core\";"],
		"good": ["import \"theme/components/button\";"]
	},
	"known-components": {
		"options": [
			{
				"allowed": ["button"],
				"catalog": ["button", "carousel"]
			}
		],
		"bad": ["const a = <wa-carousel />;"],
		"good": ["const a = <wa-button />;", "const a = <app-window />;"]
	},
	"known-classes": {
		"options": [
			{
				"known": ["gp-file"],
				"prefixes": ["wa-"],
				"allow": [],
				"wrappers": {}
			}
		],
		"bad": ["const a = <div class=\"mystery\" />;", "element.classList.add(\"mystery\");"],
		"good": ["const a = <div class=\"gp-file\" />;"]
	},
	"css-tokens": {
		"language": "css",
		"bad": [".a { color: #ff0000; }"],
		"good": [".a { color: var(--wa-color-text-normal); }"]
	},
	"css-no-vscode-variables": {
		"language": "css",
		"bad": [".a { color: var(--vscode-editor-foreground); }"],
		"good": [".a { color: var(--wa-color-text-normal); }"]
	},
	"css-no-wa-selectors": {
		"language": "css",
		"bad": ["wa-button { margin: 0; }", ".a::part(base) { margin: 0; }", ".wa-stack { margin: 0; }"],
		"good": [".gp-file { margin: 0; }"]
	},
	"css-only-in-theme": {
		"language": "css",
		"bad": [".a { margin: 0; }"],
		"good": []
	}
};

test("every rule the plugin has is here", () => {
	const tested = new Set(Object.entries(RULES).map(([name, { rule }]) => rule ?? name));

	assert.deepEqual([...tested].toSorted((one, other) => one.localeCompare(other)), Object.keys(plugin.rules).toSorted((one, other) => one.localeCompare(other)));
});

for (const [name, { rule = name, bad, good, options, language, filename }] of Object.entries(RULES)) {
	test(`${name}: caught, and what to write instead left`, () => {
		for (const code of bad) {
			assert.ok(said(rule, code, options, language, filename).length > 0, `not caught: ${code}`);
		}

		for (const code of good) {
			assert.deepEqual(said(rule, code, options, language, filename), [], `caught: ${code}`);
		}
	});
}

test("prefer-utilities: a utility is what Web Awesome's own rule for it sets, not a rule that reaches past it", () => {
	assert.deepEqual(UTILITIES["wa-stack"].sets, { "display": "flex", "flex-direction": "column" });
	assert.deepEqual(said("prefer-utilities", "import { css } from \"theme/stitches\"; css({ \"display\": \"flex\", \"flexDirection\": \"column\", \"gap\": \"var(--wa-space-xs)\" });", [{ "utilities": UTILITIES }]), ["utility", "utility"]);
});
