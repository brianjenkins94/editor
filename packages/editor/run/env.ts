import { isEntry } from "@brianjenkins94/util/env";

const QUOTES = ["\"", "'", "`"];

// A .env file's variables, as Node's util.parseEnv reads them: each line's KEY=value, `export ` before it or not, a
// quoted value's quotes taken off (a double-quoted one's \n a line break), and an unquoted one's # comment.
export function parseEnv(text: string): Record<string, string> {
	const variables: Record<string, string> = {};

	for (const line of text.split(/\r?\n/u)) {
		const match = /^\s*(?:export\s+)?([\w.-]+)\s*=(.*)$/u.exec(line);

		if (match !== null) {
			variables[match[1]] = valueOf(match[2].trim());
		}
	}

	return variables;
}

function valueOf(written: string): string {
	const quote = written.at(0);

	if (quote === undefined || !QUOTES.includes(quote)) {
		const comment = written.indexOf("#");

		return (comment === -1
			? written
			: written.slice(0, comment)).trim();
	}

	const end = written.indexOf(quote, 1);

	// (a value whose quotes go on past its line)
	if (end === -1) {
		throw new Error("Not yet implemented.");
	}

	const inner = written.slice(1, end);

	return quote === "\""
		? inner.replaceAll("\\n", "\n")
		: inner;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const util = await import("node:util");

	const text = [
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
	].join("\n");

	assert.deepEqual(parseEnv(text), util.parseEnv(text));
}
