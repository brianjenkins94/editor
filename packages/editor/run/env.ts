import { isEntry } from "@brianjenkins94/util/env";

const QUOTES = ["\"", "'", "`"];

// (where a line's KEY= ends: `export ` before it or not)
const KEY = /[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*/uy;

// A .env file's variables, as Node's util.parseEnv reads them: each KEY=value, `export ` before it or not; a quoted
// value up to its closing quote, past the end of its line if that's where the quote is, a double-quoted one's \n a line
// break; and an unquoted one to its line's end, or its # comment.
export function parseEnv(text: string): Record<string, string> {
	const content = text.replaceAll("\r\n", "\n");
	const variables: Record<string, string> = {};
	let at = 0;

	while (at < content.length) {
		const lineEnd = endOfLine(content, at);

		KEY.lastIndex = at;

		const key = KEY.exec(content);

		if (key === null) {
			at = lineEnd + 1;
		} else {
			const start = KEY.lastIndex;
			const quote = content[start];
			const end = QUOTES.includes(quote)
				? content.indexOf(quote, start + 1)
				: -1;

			if (end === -1) {
				variables[key[1]] = unquoted(content.slice(start, lineEnd));
				at = lineEnd + 1;
			} else {
				const inner = content.slice(start + 1, end);

				variables[key[1]] = quote === "\""
					? inner.replaceAll("\\n", "\n")
					: inner;
				// (what follows the closing quote on its line, a comment or not, is no part of it)
				at = endOfLine(content, end) + 1;
			}
		}
	}

	return variables;
}

function endOfLine(content: string, from: number): number {
	const newline = content.indexOf("\n", from);

	return newline === -1
		? content.length
		: newline;
}

function unquoted(written: string): string {
	const comment = written.indexOf("#");

	return (comment === -1
		? written
		: written.slice(0, comment)).trim();
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const util = await import("node:util");

	const texts = [
		[
			"# what a program reads",
			"",
			"GREETING=hello",
			"SPACED = around the equals ",
			"export EXPORTED=1",
			"COMMENTED=value # said after",
			"DOUBLE=\"two words # kept\"",
			"SINGLE='it''s'",
			"BACKTICKS=`a \"quoted\" word`",
			"BROKEN=\"one\\ntwo\"",
			"EMPTY=",
			"WINDOWS=crlf\r",
			"not a variable"
		].join("\n"),
		// (a value whose quotes go on past its line, as a private key's do)
		"KEY=\"-----BEGIN KEY-----\nline\\nescaped\n-----END KEY-----\" # after\nAFTER=after",
		"SINGLE='one\ntwo'\nBACKTICKS=`one\ntwo`\nCRLF=\"one\r\ntwo\"\r\nAFTER=after",
		"INSIDE=\"one\nNOT=a key\"\nAFTER=after",
		// (one whose quote never closes is read as unquoted, to its line's end)
		"UNCLOSED=\"one\nAFTER=after"
	];

	for (const text of texts) {
		// (Node 26 gives an object with no prototype)
		assert.deepEqual(parseEnv(text), { ...util.parseEnv(text) });
	}
}
