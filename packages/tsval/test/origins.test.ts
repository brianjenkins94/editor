import type { Told } from "../src/index";
import * as assert from "node:assert/strict";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { run } from "../src/index";

const PROGRAM = [
	"const start = 5;",
	"const apart = start * 2;",
	"class Account {",
	"\t#seen: number[] = [];",
	"\tpublic balance = start;",
	"\tpublic constructor(private readonly owner: string) {}",
	"\tpublic add(amount: number) { this.balance += amount; this.#seen.push(amount); }",
	"\tpublic last() { return this.#seen.at(-1); }",
	"\tpublic who() { return this.owner; }",
	"}",
	"const name = \"checking\";",
	"const account = new Account(name);",
	"const paid = [{ \"amount\": 1 }, { \"amount\": 2 }];",
	"for (const { amount } of paid) {",
	"\taccount.add(amount);",
	"}",
	"const { balance } = account;",
	"const total = balance;",
	"async function rounded(value: number) {",
	"\tawait undefined;",
	"\treturn Math.round(value);",
	"}",
	"const all = await Promise.all([rounded(total)]);",
	"const sum = [3, 4].reduce((one, other) => one + other, apart);",
	"let note = \"\";",
	"if (total < apart) {",
	"\tnote = \"over\";",
	"}",
	"const last = account.last();",
	"let failed: string;",
	"try {",
	"\tthrow new Error(account.who());",
	"} catch (error) {",
	"\tfailed = error.message;",
	"}"
];

async function told(lines: string[]): Promise<Told[]> {
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), "tsval-origins-"));
	const values: Told[] = [];

	try {
		const file = path.join(folder, "program.ts");

		await fs.writeFile(file, lines.join("\n"));

		assert.equal((await run(file, {
			"origins": true,
			"told": (value) => values.push(value)
		})).error, undefined);
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}

	return values;
}

// (through names, objects, lists, calls, awaits, what Promise.all waited on and what was thrown, and the branch it was
// made under)
test("a value is followed back to the lines that had a part in it, and no others", async function() {
	const origins = await told(PROGRAM);

	// (the lines, from 1, behind the last value a name had)
	function behind(name: string) {
		const seen = new Set<number>();

		(function visit(id: number) {
			if (id === undefined || seen.has(id)) {
				return;
			}

			const { from, under } = origins[id - 1];

			seen.add(id);
			from.forEach(visit);
			visit(under);
		}(origins.findLast((each) => each.name === name).id));

		return [
			...new Set(Array.from(seen, (id) => origins[id - 1].line + 1))
		].toSorted((one, other) => one - other);
	}

	assert.deepEqual(Object.fromEntries([
		"apart",
		"total",
		"all",
		"sum",
		"note",
		"last",
		"failed"
	].map((name) => [
		name,
		behind(name)
	])), {
		"apart": [1, 2],
		"total": [1, 7, 13, 18],
		"all": [1, 7, 13, 18, 19, 21, 23],
		"sum": [1, 2, 24],
		"note": [1, 2, 7, 13, 18, 26, 27],
		"last": [7, 8, 13, 29],
		"failed": [6, 9, 11, 34]
	});
});

// (an object handed around as it's filled would list all it holds each time, and a run of any size would run out of memory)
test("what values came from grows with the program, not with its square", async function() {
	const values = await told([
		"const seen: Record<string, number> = {};",
		"function add(to: Record<string, number>, at: number) { to[\"k\" + String(at)] = at; }",
		"for (let at = 0; at < 2000; at += 1) { add(seen, at); }",
		"const total = Object.values(seen).reduce((one, other) => one + other, 0);"
	]);
	const links = values.reduce((sum, { from }) => sum + from.length, 0);

	assert.ok(links < values.length * 3, `${links} links between ${values.length} values.`);
});
