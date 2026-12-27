import { isEntry } from "@brianjenkins94/util/env";

// A declaration in a stylesheet: where it is, its semicolon with it; what it styles, a nested rule's selector with the
// ones it's in; the conditions it's under, outermost first; and where its rule is.
export interface Declaration { "from": number; "to": number; "name": string; "text": string; "selector": string; "within": string[]; "rule": [number, number] }

interface Block { "from": number; "selector"?: string; "within": string[]; "found": Declaration[] }

function nested(selector: string, outer: string | undefined): string {
	if (outer === undefined) {
		return selector;
	}

	const whole = `:is(${outer})`;

	if (selector.includes("&")) {
		return selector.replaceAll("&", whole);
	}

	return /^[+>~]/u.test(selector)
		? `${whole} ${selector}`
		: `${whole} :is(${selector})`;
}

// What a stylesheet declares for elements, in the order it's written: not a font's, a page's or a keyframe's, which
// style none by themselves.
export function declarationsOf(css: string): Declaration[] {
	// (as long as it was, so a place in it is one in the stylesheet)
	const text = css.replaceAll(/\/\*[\s\S]*?(?:\*\/|$)/gu, (comment) => " ".repeat(comment.length));
	const found: Declaration[] = [];
	const blocks: Block[] = [];
	let from = 0;

	function ends(to: number, after: number): void {
		const said = text.slice(from, to);
		const start = from + said.length - said.trimStart().length;
		const [, name] = /^([-\w]+)\s*:/u.exec(said.trimStart()) ?? [];
		const block = blocks.at(-1);

		if (name !== undefined && block?.selector !== undefined) {
			const declaration: Declaration = {
				"from": start,
				"to": after,
				"name": name,
				"text": said.trim(),
				"selector": block.selector,
				"within": block.within,
				"rule": [block.from, 0]
			};

			block.found.push(declaration);
			found.push(declaration);
		}
	}

	for (const { "0": token, index } of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\((?:[^()"']|\([^()]*\)|"[^"]*"|'[^']*')*\)|[;{}]/gu)) {
		if (token === "{") {
			const said = text.slice(from, index);
			const prelude = said.trim();
			const outer = blocks.at(-1);
			const start = from + said.length - said.trimStart().length;

			blocks.push(prelude.startsWith("@")
				? {
						"from": start,
						"selector": /^@(?:container|layer|media|scope|starting-style|supports)\b/u.test(prelude)
							? outer?.selector
							: undefined,
						"within": [
							...outer?.within ?? [],
							prelude
						],
						"found": []
					}
				: {
						"from": start,
						"selector": outer?.within.some((each) => /^@(?:[-\w]*keyframes|font-|page|property)/u.test(each)) === true
							? undefined
							: nested(prelude, outer?.selector),
						"within": outer?.within ?? [],
						"found": []
					});
			from = index + 1;
		} else if (token === ";") {
			ends(index, index + 1);
			from = index + 1;
		} else if (token === "}") {
			ends(index, index);

			for (const declaration of blocks.pop()?.found ?? []) {
				declaration.rule[1] = index + 1;
			}

			from = index + 1;
		}
	}

	return found;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const css = [
		"@import \"theme.css\";",
		"@font-face { font-family: \"A\"; src: url(a.woff2) }",
		"/* a: b; { */",
		"@layer page {",
		"\t.card, .panel {",
		"\t\tcolor: red; /* why; */",
		"\t\tbackground: url(\"data:image/svg+xml;utf8,<svg>{}</svg>\")",
		"\t}",
		"}",
		"@media (width < 40rem) {",
		// eslint-disable-next-line webawesome/no-css-in-strings -- a stylesheet to read, which styles nothing
		"\tul { > li { margin: 0; } &:hover { --gap: 1px } a { top: 0 } }",
		"}",
		"@keyframes in { from { opacity: 0 } }"
	].join("\n");
	const found = declarationsOf(css);

	assert.deepEqual(found.map(({ text, selector, within }) => [text, selector, within]), [
		[
			"color: red",
			".card, .panel",
			["@layer page"]
		],
		[
			"background: url(\"data:image/svg+xml;utf8,<svg>{}</svg>\")",
			".card, .panel",
			["@layer page"]
		],
		[
			"margin: 0",
			":is(ul) > li",
			["@media (width < 40rem)"]
		],
		[
			"--gap: 1px",
			":is(ul):hover",
			["@media (width < 40rem)"]
		],
		[
			"top: 0",
			":is(ul) :is(a)",
			["@media (width < 40rem)"]
		]
	]);
	assert.equal(css.slice(found[0].from, found[0].to), "color: red;");
	assert.ok(/^\.card, \.panel \{[\s\S]*\}$/u.test(css.slice(...found[1].rule)));
}
