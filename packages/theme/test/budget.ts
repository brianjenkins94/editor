/**
 * The styling budget (D-59): what's left outside Web Awesome and the theme, counted, and held to budget.json.
 *
 * - stitchesDeclarations: the declarations in every call on the theme's Stitches (packages/theme/src/stitches.ts),
 *   however it's imported: each surface's styles (theme/styles/*), the theme's own sheets, a composed component's
 *   recipe, and anywhere a Stitches call is still made outside the theme, so a style moved out of a sheet into a
 *   `css({…})` still counts.
 * - webawesomeDisables: the `eslint-disable…` comments that turn a webawesome/* rule off.
 * - elementsInPlace: the div and span elements an app's code makes, in JSX or by a call that makes one. An interface's elements
 *   belong in a component (D-70), so components/ and the theme aren't counted, nor are tests.
 *
 * Each counts every file git tracks.
 *
 * Each is held file by file, and each file's may only go down (D-59): a file budget.json doesn't name has none. Over its
 * budget fails, and a raise means editing budget.json, which shows in the diff; under it fails too, until budget.json
 * is lowered to the new count, so the room a removal made can't be spent unseen, here or in another file. The
 * performance budgets (packages/editor/test/performance.ts) are held in a committed file the same way.
 *
 *     node --import tsx --test packages/theme/test/budget.ts
 */
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import ts from "typescript";

const budget = JSON.parse(fs.readFileSync(new URL("../budget.json", import.meta.url)));
const root = url.fileURLToPath(new URL("../../../", import.meta.url));

// What git tracks, by its paths from the repository's top: `git ls-files`, or where nothing can be spawned (ENOSYS: the
// editor), its index read here. (Not isomorphic-git's: the theme would need git in the browser, F-28, which needs the
// theme.) An index entry, versions 2 and 3, is 62 bytes of stat, object id and flags (two more when version 3 marks it
// extended), then its path, NUL-padded to a multiple of 8; a path in conflict has an entry per stage.
function trackedPaths() {
	try {
		return execFileSync("git", ["ls-files"], { "cwd": root, "encoding": "utf8", "maxBuffer": 1 << 28 }).split("\n").filter((file) => file !== "");
	} catch (error) {
		if (error.code !== "ENOSYS") {
			throw error;
		}
	}

	const index = fs.readFileSync(root + ".git/index", { "encoding": null });

	if (index.toString("latin1", 0, 4) !== "DIRC" || ![2, 3].includes(index.readUInt32BE(4))) {
		throw new Error("budget.ts reads git index versions 2 and 3: .git/index is " + index.readUInt32BE(4));
	}

	const paths = new Set<string>();
	let offset = 12;

	for (let entry = index.readUInt32BE(8); entry > 0; entry -= 1) {
		const flags = index.readUInt16BE(offset + 60);
		const start = offset + 62 + (flags & 0x4000
			? 2
			: 0);
		const end = index.indexOf(0, start);

		paths.add(index.toString("utf8", start, end));
		offset += Math.ceil((end - offset + 1) / 8) * 8;
	}

	return [...paths];
}

const files = trackedPaths().filter((file) => fs.existsSync(root + file));
const read = (file) => fs.readFileSync(root + file);
const sources = files.filter((file) => /\.[cm]?[jt]sx?$/u.test(file));

// theme/stitches from outside the theme, or a path from inside it that resolves to the theme's stitches.ts.
function isStitches(file, specifier) {
	return specifier === "theme/stitches" || (specifier.startsWith(".") && /^packages\/theme\/src\/stitches(?:\.ts)?$/u.test(path.posix.join(path.posix.dirname(file), specifier)));
}

/** The declarations in a file's calls on theme/stitches' css, recipe, globalCss, stylesheet, unlayeredGlobalCss and keyframes: every property whose value isn't an object (an object is a nested selector, an at-rule,
 *  a variant or a keyframe). */
function stitchesDeclarations(file) {
	const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
	const names = new Set();
	let count = 0;

	for (const statement of source.statements) {
		if (ts.isImportDeclaration(statement) && isStitches(file, (statement.moduleSpecifier as ts.StringLiteral).text)) {
			for (const element of (statement.importClause?.namedBindings as ts.NamedImports | undefined)?.elements ?? []) {
				if ([
					"css",
					"recipe",
					"globalCss",
					"unlayeredGlobalCss",
					"keyframes",
					"stylesheet"
				].includes((element.propertyName ?? element.name).text)) {
					names.add(element.name.text);
				}
			}
		}
	}

	const styles = (object) => {
		for (const property of object.properties) {
			if (ts.isPropertyAssignment(property) && ts.isObjectLiteralExpression(property.initializer)) {
				styles(property.initializer);
			} else if (ts.isPropertyAssignment(property) && ts.isArrayLiteralExpression(property.initializer)) {
				// compoundVariants: each one's `css`
				for (const element of property.initializer.elements.filter(ts.isObjectLiteralExpression)) {
					styles(element);
				}
			} else if (ts.isPropertyAssignment(property)) {
				count += 1;
			}
		}
	};

	const visit = (node) => {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
			for (const argument of node.arguments.filter(ts.isObjectLiteralExpression)) {
				styles(argument);
			}
		}

		ts.forEachChild(node, visit);
	};

	if (names.size > 0) {
		visit(source);
	}

	return count;
}

/** The comments in a file that turn a webawesome/* rule off. */
function disables(text) {
	return [
		...text.matchAll(/(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?\s[^\n]*?webawesome\//gu)
	].length;
}

// The div and span elements a file makes: `<div>` in JSX, or `createElement("div")` or a file's own `element("div")`.
function elementsInPlace(file) {
	const laysOut = (name: string) => ["div", "span"].includes(name);
	let count = 0;

	ts.forEachChild(ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true), function visit(node) {
		if (ts.isJsxOpeningLikeElement(node) && laysOut(node.tagName.getText())) {
			count += 1;
		} else if (ts.isCallExpression(node) && /(?:^|\.)(?:createElement|element)$/u.test(node.expression.getText()) && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0]) && laysOut(node.arguments[0].text)) {
			count += 1;
		}

		ts.forEachChild(node, visit);
	});

	return count;
}

/** Each file's count, where it has one. */
function tally(list, count): Record<string, number> {
	return Object.fromEntries(list.map((file) => [
		file,
		count(file)
	]).filter(([, found]) => found > 0));
}

const counts = {
	// (but not tokens.ts: it's Web Awesome's own tokens, retoned, which is what the theme is)
	"stitchesDeclarations": tally(sources.filter((file) => file !== "packages/theme/src/tokens.ts"), stitchesDeclarations),
	"webawesomeDisables": tally(files.filter((file) => /\.(?:css|[cm]?[jt]sx?)$/u.test(file)), (file) => disables(read(file))),
	"elementsInPlace": tally(sources.filter((file) => !/^(?:components|examples|packages\/theme)\/|(?:^|\/)(?:test|spec)\/|\.(?:test|spec)\./u.test(file)), elementsInPlace)
};

const INSTEAD = {
	"stitchesDeclarations": "with what Web Awesome's components and utility classes cover",
	"webawesomeDisables": "with what Web Awesome's components and utility classes cover",
	"elementsInPlace": "by making what they lay out a component of its own, in components/, or using one that's there (D-70)"
};

for (const [name, byFile] of Object.entries(counts)) {
	test(`${name} is held to each file's budget`, () => {
		const held = budget[name] ?? {};
		const over = [];
		const under = [];

		for (const file of new Set([
			...Object.keys(byFile),
			...Object.keys(held)
		])) {
			const found = byFile[file] ?? 0;
			const allowed = held[file] ?? 0;

			if (found > allowed) {
				over.push(`  ${file}: ${found}, over its ${allowed}`);
			} else if (found < allowed) {
				under.push(`  ${file}: ${found}, under its ${allowed}`);
			}
		}

		if (over.length > 0) {
			throw new Error(`${name} is over budget (packages/theme/budget.json). Take it back down, ${INSTEAD[name]}, or raise that file's budget there, where the diff shows it:\n${over.join("\n")}`);
		}

		if (under.length > 0) {
			throw new Error(`${name} went down: lower these in packages/theme/budget.json (a file at 0 comes out), so the room isn't spent unseen:\n${under.join("\n")}`);
		}
	});
}
