/**
 * An agent's language tools (`code.references`, `code.rename`, `code.move`, `code.problems`), as a person has them.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/code-tools.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("code-tools");
const ask = async (name: string, args: unknown) => session.request(name, args, 60_000);

test("a name's uses, its rename everywhere, a file moved with its imports, and what a change breaks in what imports it", async () => {
	await ask("files.write", { "path": "shop/tsconfig.json", "content": "{ \"compilerOptions\": { \"module\": \"esnext\", \"moduleResolution\": \"bundler\", \"target\": \"esnext\", \"strict\": true } }\n" });
	await ask("files.write", { "path": "shop/rate.ts", "content": "import { unit } from \"./unit\";\n\nexport const rate = unit * 2;\n" });
	await ask("files.write", { "path": "shop/unit.ts", "content": "export const unit = 1;\n" });
	await ask("files.write", { "path": "shop/total.ts", "content": "import { rate } from \"./rate\";\n\nexport const total: number = rate * 10;\n// rate\n" });

	// (the comment only mentions it)
	const used = await ask("code.references", { "path": "shop/rate.ts", "line": 3, "name": "rate" });

	assert.deepEqual(used.places.map(({ file, line }) => `${file}:${String(line)}`).toSorted(), ["shop/rate.ts:3", "shop/total.ts:1", "shop/total.ts:3"]);

	// (TypeScript's server read them itself: where it can't, it says so and asks for each, over a minute for a repository)
	assert.deepEqual(session.printed().filter((line) => line.includes("[type-server]")), []);

	const renamed = await ask("code.rename", { "path": "shop/rate.ts", "line": 3, "name": "rate", "to": "price" });

	assert.deepEqual(renamed.files.toSorted(), ["shop/rate.ts", "shop/total.ts"]);

	const total = await ask("files.read", { "path": "shop/total.ts" });

	assert.equal(total.dirty, false);
	assert.match(total.content, /total: number = price \* 10/u);

	// Into a folder: what imports it follows, and so does what it imports.
	const moved = await ask("code.move", { "from": "shop/rate.ts", "to": "shop/prices/rate.ts" });

	assert.deepEqual(moved.files.toSorted(), ["shop/prices/rate.ts", "shop/total.ts"], JSON.stringify(moved));
	assert.match((await ask("files.read", { "path": "shop/total.ts" })).content, /from "\.\/prices\/rate"/u);
	assert.match((await ask("files.read", { "path": "shop/prices/rate.ts" })).content, /from "\.\.\/unit"/u);
	await assert.rejects(ask("code.move", { "from": "shop/total.ts", "to": "shop/unit.ts" }), /already/u);

	// A folder, imported by its index, by its file as Node names it, and from within: each import stays as it was written.
	await ask("files.write", { "path": "shop/tax/index.ts", "content": "import { unit } from \"../unit.js\";\n\nexport { part } from \"./part\";\nexport const tax = unit;\n" });
	await ask("files.write", { "path": "shop/tax/part.ts", "content": "export const part = 1;\n" });
	await ask("files.write", { "path": "shop/bill.ts", "content": "import { tax } from \"./tax\";\nimport { part } from \"./tax/part.js\";\n\nexport const bill = [tax, part];\n" });
	await ask("code.move", { "from": "shop/tax", "to": "shop/state/duty" });
	assert.match((await ask("files.read", { "path": "shop/bill.ts" })).content, /"\.\/state\/duty";[^"]+"\.\/state\/duty\/part\.js"/u);
	assert.match((await ask("files.read", { "path": "shop/state/duty/index.ts" })).content, /"\.\.\/\.\.\/unit\.js";[^"]+"\.\/part"/u);

	// A change nobody has open breaks the file importing it, not the one changed.
	assert.deepEqual((await ask("code.problems", { "paths": ["shop/prices/rate.ts"] })).problems.filter((each) => each.source === "ts"), []);
	await ask("files.edit", { "path": "shop/prices/rate.ts", "old": "unit * 2", "new": "String(unit)" });

	const broken = await ask("code.problems", { "paths": ["shop/prices/rate.ts"] });

	assert.deepEqual(broken.checked, ["shop/prices/rate.ts", "shop/total.ts"]);
	assert.deepEqual(broken.problems.filter((each) => each.source === "ts").map(({ file, line, code }) => [file, line, code]), [
		["shop/total.ts", 3, 2362]
	], JSON.stringify(broken));
});
