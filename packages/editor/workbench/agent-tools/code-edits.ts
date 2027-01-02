import type typescript from "typescript";
import type { Node, SourceFile } from "typescript";
import { isEntry } from "@brianjenkins94/util/env";

type TypeScript = typeof typescript;

// An edit to a code file: to the thing it names, from what it's in down to it; to code in that; or beside either.
export interface CodeEdit { "in"?: string | string[]; "old"?: string; "new": string; "at"?: "after" | "before" }

export interface Change { "start": number; "end": number; "text": string }

// (`text` where any part of it is only text: a string's, a comment's)
interface Token { "start": number; "end": number; "text": boolean }

interface Range { "start": number; "end": number }

const COMMENT = /^#![^\n]*|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu;
const WORD = /[\w$]/u;

function lineOf(source: SourceFile, at: number): number {
	return source.getLineAndCharacterOfPosition(at).line + 1;
}

// The first place a file doesn't parse, or undefined.
export function unparsedAt(ts: TypeScript, file: string, text: string): string | undefined {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const [first] = (source as unknown as { "parseDiagnostics": { "start": number; "messageText": Parameters<TypeScript["flattenDiagnosticMessageText"]>[0] }[] }).parseDiagnostics;

	if (first === undefined) {
		return undefined;
	}

	const line = lineOf(source, first.start);

	return `line ${String(line)}, ${ts.flattenDiagnosticMessageText(first.messageText, " ")} (${text.split("\n")[line - 1].trim().slice(0, 120)})`;
}

// Every token of a file in order, its comments among them.
function tokensOf(ts: TypeScript, source: SourceFile): Token[] {
	const tokens: Token[] = [];
	let last = 0;

	const comments = (until: number): void => {
		for (const { index, "0": comment } of source.text.slice(last, until).matchAll(COMMENT)) {
			tokens.push({ "start": last + index, "end": last + index + comment.length, "text": true });
		}
	};

	(function visit(node: Node): void {
		if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
			return;
		}

		const children = node.getChildren(source);

		if (children.length > 0) {
			children.forEach(visit);

			return;
		}

		const start = node.getStart(source);

		comments(start);

		// (the space around what a tag holds is only how it's laid out)
		const said = source.text.slice(start, node.end);
		const [lead, trail] = ts.isJsxText(node)
			? [said.length - said.trimStart().length, said.length - said.trimEnd().length]
			: [0, 0];

		if (said.trim() !== "") {
			tokens.push({
				"start": start + lead,
				"end": node.end - trail,
				"text": ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node) || ts.isRegularExpressionLiteral(node)
			});
		}

		last = Math.max(last, node.end);
	})(source);

	return tokens;
}

// Where tokens in a row say what `code` does, whatever the spacing of either.
function runsOf(text: string, tokens: Token[], code: string): Range[] {
	const runs: Range[] = [];

	for (let from = 0; from < tokens.length; from += 1) {
		let rest = code;
		let index = from;

		while (rest !== "" && index < tokens.length) {
			const token = text.slice(tokens[index].start, tokens[index].end);
			const left = rest.slice(token.length);

			if (!rest.startsWith(token) || (WORD.test(token.at(-1)) && WORD.test(left.charAt(0)))) {
				break;
			}

			rest = left.trimStart();
			index += 1;
		}

		if (rest === "" && index > from) {
			runs.push({ "start": tokens[from].start, "end": tokens[index - 1].end });
		}
	}

	return runs;
}

// Where `old` is in a range: as code, or word for word where neither end cuts a name in two.
function placesOf(source: SourceFile, tokens: Token[], old: string, within: Range): { "places": Range[]; "cut"?: string } {
	const { text } = source;
	const code = old.trim();
	const places = new Map<number, Range>();
	let cut: string | undefined;

	if (code === "") {
		throw new TypeError("the code to replace is only space");
	}

	for (const run of runsOf(text, tokens.filter(({ start, end }) => start >= within.start && end <= within.end), code)) {
		places.set(run.start, run);
	}

	for (let at = text.indexOf(code, within.start); at !== -1 && at + code.length <= within.end; at = text.indexOf(code, at + code.length)) {
		const end = at + code.length;
		const split = tokens.find((token) => !token.text && [at, end].some((edge) => edge > token.start && edge < token.end));

		if (split === undefined) {
			places.set(at, { "start": at, "end": end });
		} else {
			cut ??= `line ${String(lineOf(source, at))} has it only as part of ${text.slice(split.start, split.end)}`;
		}
	}

	return {
		"places": [
			...places.values()
		].toSorted((left, right) => left.start - right.start),
		"cut": cut
	};
}

// What a thing in the code goes by: its own name, the module an import is from, or what a call that's a statement is
// given first of all by name, as test("greets", …) is.
function nameOf(ts: TypeScript, node: Node): string | undefined {
	if (ts.isImportDeclaration(node)) {
		return (node.moduleSpecifier as typescript.StringLiteral).text;
	}

	if (ts.isConstructorDeclaration(node)) {
		return "constructor";
	}

	if (ts.isExportAssignment(node)) {
		return "default";
	}

	if (ts.isExpressionStatement(node)) {
		let { expression } = node;

		while (ts.isAwaitExpression(expression) || ts.isVoidExpression(expression)) {
			({ expression } = expression as typescript.AwaitExpression);
		}

		return ts.isCallExpression(expression)
			? expression.arguments.find((argument) => ts.isStringLiteralLike(argument))?.text
			: undefined;
	}

	if (ts.isParameter(node) || ts.isBindingElement(node) || ts.isPropertyAccessExpression(node) || ts.isMetaProperty(node)) {
		return undefined;
	}

	const { name } = node as Partial<typescript.NamedDeclaration>;

	return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name))
		? name.text
		: undefined;
}

// The thing a chain of names leads to, each somewhere in the one before.
function named(ts: TypeScript, source: SourceFile, names: string[]): Node {
	let outer: Node = source;

	for (const [index, name] of names.entries()) {
		const found: Node[] = [];
		const seen: string[] = [];

		ts.forEachChild(outer, function visit(node) {
			const its = nameOf(ts, node);

			// (an import's names are the names of what's declared elsewhere: they're found in their import)
			if (its !== undefined && !(ts.isImportSpecifier(node) && index === 0)) {
				if (its === name) {
					found.push(node);
				} else {
					seen.push(its);
				}
			}

			ts.forEachChild(node, visit);
		});

		const declared = found.filter((node) => !ts.isExpressionStatement(node));
		const mine = declared.length > 0
			? declared
			: found;
		const where = index === 0
			? source.fileName
			: names[index - 1];

		if (mine.length === 0) {
			throw new Error(`nothing in ${where} is named ${name}; it has ${[
				...new Set(seen)
			].slice(0, 20).join(", ") || "no names"}`);
		}

		if (mine.length > 1) {
			throw new Error(`${where} has ${String(mine.length)} things named ${name}, on lines ${mine.map((node) => String(lineOf(source, node.getStart(source)))).join(", ")}: name what the one meant is in first, as in: ["outer", "${name}"]`);
		}

		[outer] = mine;
	}

	// (const x = 1 is a statement of one declaration)
	return ts.isVariableDeclaration(outer) && ts.isVariableDeclarationList(outer.parent) && outer.parent.declarations.length === 1 && ts.isVariableStatement(outer.parent.parent)
		? outer.parent.parent
		: outer;
}

// The list a node is one of, and whether commas part it; undefined where nothing can go beside it.
function listOf(ts: TypeScript, node: Node): { "siblings": readonly Node[]; "commas": boolean } | undefined {
	const { parent } = node;

	if (parent === undefined) {
		return undefined;
	}

	const siblings = ts.forEachChild(parent, () => undefined, (nodes) => (nodes.includes(node)
		? nodes
		: undefined)) as readonly Node[] | undefined;

	return siblings === undefined
		? undefined
		: {
				"siblings": siblings,
				"commas": !(ts.isSourceFile(parent) || ts.isBlock(parent) || ts.isModuleBlock(parent) || ts.isCaseOrDefaultClause(parent) || ts.isCaseBlock(parent) || ts.isClassLike(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeLiteralNode(parent) || ts.isJsxElement(parent) || ts.isJsxFragment(parent))
			};
}

// The outermost thing in a list that starts, or ends, where a range does, and is within it.
function listedAt(ts: TypeScript, source: SourceFile, range: Range, edge: "end" | "start"): Node | undefined {
	return ts.forEachChild(source, function visit(node): Node | undefined {
		if (node.end < range.start || node.getStart(source) > range.end) {
			return undefined;
		}

		// (a statement said without its semicolon is still that statement)
		const end = source.text[node.end - 1] === ";" && node.end - 1 === range.end
			? range.end
			: node.end;

		return node.getStart(source) >= range.start && end <= range.end && (edge === "start"
			? node.getStart(source) === range.start
			: end === range.end) && listOf(ts, node) !== undefined
			? node
			: ts.forEachChild(node, visit);
	});
}

// Where a node starts with the comments that are its own: those right above it, no blank line between.
function commentedFrom(ts: TypeScript, source: SourceFile, node: Node): number {
	let start = node.getStart(source);

	for (const comment of (ts.getLeadingCommentRanges(source.text, node.getFullStart()) ?? []).toReversed()) {
		if (/\n[^\S\n]*\n/u.test(source.text.slice(comment.end, start))) {
			break;
		}

		start = comment.pos;
	}

	return start;
}

const indentAt = (text: string, at: number): string => /^[^\S\n]*/u.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))[0];
const startsLine = (text: string, at: number): boolean => text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim() === "";

function beside(ts: TypeScript, source: SourceFile, node: Node, at: "after" | "before", code: string): Change {
	const { text } = source;
	const list = listOf(ts, node);

	if (list === undefined) {
		throw new Error(`nothing can go ${at} ${text.slice(node.getStart(source), node.end).slice(0, 60)}: it isn't one of a list, or of a block's statements`);
	}

	const { siblings, commas } = list;
	const start = commentedFrom(ts, source, node);
	const neighbour = siblings[siblings.indexOf(node) + (at === "after"
		? 1
		: -1)];

	if (commas) {
		const parting = "," + (startsLine(text, start)
			? "\n" + indentAt(text, start)
			: " ");
		const item = code.replace(/,$/u, "");

		return at === "after"
			? { "start": node.end, "end": node.end, "text": parting + item }
			: { "start": start, "end": start, "text": item + parting };
	}

	const end = ts.getTrailingCommentRanges(text, node.end)?.at(-1)?.end ?? node.end;
	const between = neighbour === undefined
		? undefined
		: at === "after"
			? text.slice(end, commentedFrom(ts, source, neighbour))
			: text.slice(neighbour.end, start);
	// (a blank line where the one beside it has one, or where there's none and it's more than a line)
	const parting = ((between === undefined
		? code.includes("\n")
		: /\n[^\S\n]*\n/u.test(between))
		? "\n\n"
		: "\n") + indentAt(text, start);

	return at === "after"
		? { "start": end, "end": end, "text": parting + code }
		: { "start": start, "end": start, "text": code + parting };
}

// What's from one thing in a list to another in it, taken out with its own comments, its line and the comma it leaves.
function takenOut(ts: TypeScript, source: SourceFile, first: Node, last: Node): Change {
	const { text } = source;
	let start = commentedFrom(ts, source, first);
	let { end } = last;

	if (listOf(ts, first).commas) {
		const [comma] = /^\s*,/u.exec(text.slice(end)) ?? [""];

		end += comma.length;

		if (comma === "") {
			start -= /,?\s*$/u.exec(text.slice(0, start))[0].length;

			return { "start": start, "end": end, "text": "" };
		}
	} else {
		end = ts.getTrailingCommentRanges(text, end)?.at(-1)?.end ?? end;
	}

	const [after] = /^[^\S\n]*\n?/u.exec(text.slice(end));

	if (startsLine(text, start) && after.endsWith("\n")) {
		start = text.lastIndexOf("\n", start - 1) + 1;
		end += after.length;

		// (of a blank line before it and one after, one)
		if (/(?:^|\n)[^\S\n]*\n$/u.test(text.slice(0, start))) {
			end += /^[^\S\n]*\n|^/u.exec(text.slice(end))[0].length;
		}
	} else {
		end += /^[^\S\n]*/u.exec(text.slice(end))[0].length;
	}

	return { "start": start, "end": end, "text": "" };
}

// What an edit changes, one change for each place it's to. It's to one place, or `count` of them, or any number: what's
// found otherwise is an error that says what's there.
export function changesOf(ts: TypeScript, file: string, text: string, edit: CodeEdit, count: number | "any" = 1): Change[] {
	const { old, at } = edit;
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const names = [edit.in ?? []].flat();
	const target = names.length === 0
		? undefined
		: named(ts, source, names);
	const code = edit.new.trim();

	if (old === undefined) {
		if (target === undefined) {
			throw new TypeError("an edit says what it's to: in, the name of a thing in the file, or old, the code to replace");
		}

		if (at !== undefined) {
			return [
				beside(ts, source, target, at, code)
			];
		}

		return [
			code === "" && listOf(ts, target) !== undefined
				? takenOut(ts, source, target, target)
				: {
						"start": /^\/[*/]/u.test(code)
							? commentedFrom(ts, source, target)
							: target.getStart(source),
						"end": target.end,
						"text": listOf(ts, target)?.commas === true
							? code.replace(/,$/u, "")
							: code
					}
		];
	}

	const { places, cut } = placesOf(source, tokensOf(ts, source), old, target === undefined
		? { "start": 0, "end": text.length }
		: {
				"start": commentedFrom(ts, source, target),
				"end": target.end
			});
	const where = target === undefined
		? file
		: `${file}'s ${names.join(" › ")}`;

	if (places.length === 0) {
		throw new Error(`the code to replace isn't in ${where}${cut === undefined
			? " (its spacing needn't match, the rest must)"
			: `: ${cut}`}`);
	}

	if (count !== "any" && places.length !== count) {
		throw new Error(`the code to replace is in ${where} ${String(places.length)} times, on lines ${places.slice(0, 10).map(({ start }) => String(lineOf(source, start))).join(", ")}, not ${String(count)}: say what the one meant is in, or give more of it`);
	}

	return places.map(function(place) {
		if (at !== undefined) {
			const node = listedAt(ts, source, place, at === "after"
				? "end"
				: "start");

			if (node === undefined) {
				throw new Error(`nothing can go ${at} that on line ${String(lineOf(source, place.start))}: it isn't a whole statement, or one of a list`);
			}

			return beside(ts, source, node, at, code);
		}

		if (code === "") {
			const [first, last] = [
				listedAt(ts, source, place, "start"),
				listedAt(ts, source, place, "end")
			];

			if (first !== undefined && last !== undefined && first.parent === last.parent) {
				return takenOut(ts, source, first, last);
			}
		}

		// (the space around it is a part of it where the file has the same)
		const [[before], [after]] = [
			/^\s*/u.exec(old),
			/\s*$/u.exec(old)
		];
		const leads = text.slice(0, place.start).endsWith(before);
		const trails = text.startsWith(after, place.end);

		const led = leads
			? edit.new
			: edit.new.trimStart();

		return {
			"start": leads
				? place.start - before.length
				: place.start,
			"end": trails
				? place.end + after.length
				: place.end,
			"text": trails
				? led
				: led.trimEnd()
		};
	});
}

export function applied(text: string, changes: Change[]): string {
	let after = "";
	let from = 0;

	for (const { start, end, "text": replacement } of changes.toSorted((left, right) => left.start - right.start)) {
		after += text.slice(from, start) + replacement;
		from = end;
	}

	return after + text.slice(from);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { "default": ts } = await import("typescript");

	const TEXT = `import { a, b } from "./letters";

const LIMIT = 10; // most

// Says hello.
export function greet(name: string): string {
	const options = {
		"loud": true,
		"times": 2
	};

	call(name, options);

	return "hello " + name;
}

class Greeter {
	greet(): void {
		call("x");
	}
}

test("greets", () => {
	greet("Ada");
});
`;
	const edited = (edit: CodeEdit, count?: number | "any"): string => applied(TEXT, changesOf(ts, "a.ts", TEXT, edit, count));
	const has = (edit: CodeEdit, was: string, is: string): void => {
		assert.ok(TEXT.includes(was));
		assert.equal(edited(edit), TEXT.replace(was, () => is));
	};

	// Code is found whatever its spacing, and only as whole names.
	has({ "old": "const options = { \"loud\": true, \"times\": 2 };", "new": "const options = {};" }, "const options = {\n\t\t\"loud\": true,\n\t\t\"times\": 2\n\t};", "const options = {};");
	assert.throws(() => edited({ "old": "LIM", "new": "MAX" }), /only as part of LIMIT/u);
	assert.throws(() => edited({ "old": "greet(", "new": "hail(" }), /3 times, on lines 6, 18, 24, not 1/u);
	has({ "in": "greets", "old": "greet(", "new": "hail(" }, "greet(\"Ada\")", "hail(\"Ada\")");

	// What a string or a comment says is text.
	has({ "old": "ello \"", "new": "i \"" }, "hello \" +", "hi \" +");
	has({ "old": "hello.", "new": "hi." }, "Says hello.", "Says hi.");

	// A thing is named, by what it's in where its name isn't enough, and replaced, keeping its comment unless given one.
	assert.throws(() => edited({ "in": "greet", "new": "" }), /2 things named greet, on lines 6, 18/u);
	assert.throws(() => edited({ "in": "great", "new": "" }), /nothing in a\.ts is named great; it has .*greet/u);
	has({
		"in": ["Greeter", "greet"],
		"new": "greet() {}"
	}, "greet(): void {\n\t\tcall(\"x\");\n\t}", "greet() {}");
	has({ "in": "LIMIT", "new": "const LIMIT = 20;" }, "10;", "20;");

	// Beside it, with the comma or the line that parts it from the next.
	has({
		"in": ["./letters", "a"],
		"at": "after",
		"new": "c"
	}, "{ a, b }", "{ a, c, b }");
	has({ "in": "loud", "at": "before", "new": "\"kind\": 1," }, "\"loud\": true", "\"kind\": 1,\n\t\t\"loud\": true");
	has({ "in": "LIMIT", "at": "after", "new": "const LEAST = 1;" }, "// most\n", "// most\n\nconst LEAST = 1;\n");
	has({ "old": "call(name, options)", "at": "after", "new": "log();" }, "options);\n", "options);\n\n\tlog();\n");

	// Taken out, with its comment and its comma.
	has({ "in": "times", "new": "" }, "true,\n\t\t\"times\": 2", "true");
	has({ "in": "loud", "new": "" }, "\t\t\"loud\": true,\n", "");
	has({
		"in": ["./letters", "a"],
		"new": ""
	}, "{ a, b }", "{ b }");
	has({ "old": "call(name, options);", "new": "" }, "\tcall(name, options);\n\n", "");
	assert.equal(edited({ "in": "LIMIT", "new": "" }), TEXT.replace("const LIMIT = 10; // most\n\n", ""));

	assert.equal(unparsedAt(ts, "a.ts", TEXT), undefined);
	assert.match(unparsedAt(ts, "a.ts", "const a = 1;\nfunction ((b) {}\n"), /^line 2, /u);
}
