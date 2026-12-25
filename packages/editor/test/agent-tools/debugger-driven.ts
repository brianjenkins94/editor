/**
 * The debugger as an agent drives it (`debug.*`): F5's session, its breakpoints the gutter's, stepped as the toolbar
 * steps it, and read as the Call Stack and Variables views read it.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/debugger-driven.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("debugger-driven");

function ask(name: string, args?: unknown) {
	return session.request(name, args, 60_000);
}

// (where a session is, but for what it sees)
function where({ state, reason, line, code }) {
	return {
		"state": state,
		"reason": reason,
		"line": line,
		"code": code
	};
}

test("the debugger, as an agent drives it: to a breakpoint, a step, on to the end, then stopped", async () => {
	await ask("files.write", {
		"path": "driven.ts",
		"content": "const rate = 2;\nconst total = rate * 10;\nconsole.log(\"total \" + total);\n"
	});

	const stopped = await ask("debug.start", {
		"program": "driven.ts",
		"breakpoints": [2]
	});

	assert.deepEqual(where(stopped), {
		"state": "stopped",
		"reason": "breakpoint",
		"line": 2,
		"code": "const total = rate * 10;"
	});
	assert.deepEqual((await ask("debug.sessions")).map((each) => each.session), [stopped.session]);

	const stepped = await ask("debug.step", {
		"session": stopped.session,
		"action": "next"
	});

	assert.equal(stepped.line, 3);
	assert.ok(stepped.locals.some(({ name, value }) => name === "total" && value === "20"), JSON.stringify(stepped.locals));

	const ended = await ask("debug.step", { "action": "continue" });

	assert.equal(ended.state, "terminated");
	assert.deepEqual(ended.output, ["total 20"]);

	// Another, its breakpoint moved from here, stopped from here.
	await ask("debug.breakpoints", {
		"program": "driven.ts",
		"lines": [1]
	});

	const again = await ask("debug.start", { "program": "driven.ts" });

	assert.equal(again.line, 1);
	assert.equal((await ask("debug.stop", { "session": again.session })).state, "terminated");
	assert.deepEqual(await ask("debug.sessions"), []);
	await ask("debug.breakpoints", {
		"program": "driven.ts",
		"lines": []
	});
});

test("a call the policy hasn't decided stops the session asking, and the agent answers as the Margin's Skip does", async () => {
	await ask("files.write", {
		"path": "decided.ts",
		"content": "import { writeFileSync } from \"node:fs\";\n\nwriteFileSync(\"decided.txt\", \"written\");\nconsole.log(\"done\");\n"
	});

	const asked = await ask("debug.start", { "program": "decided.ts" });

	assert.deepEqual(where(asked), {
		"state": "stopped",
		"reason": "capability",
		"line": 3,
		"code": "writeFileSync(\"decided.txt\", \"written\");"
	});

	const ended = await ask("debug.decide", { "choice": "skip" });

	assert.equal(ended.state, "terminated");
	assert.deepEqual(ended.output, ["done"]);
	await assert.rejects(ask("files.read", { "path": "decided.txt" }));
});

test("stopped, an expression is worth what it is there, and a breakpoint's condition, count and message are read as it's reached", async () => {
	await ask("files.write", {
		"path": "prices.ts",
		"content": "import { existsSync, writeFileSync } from \"node:fs\";\n\nconst sold: { price: number }[] = [];\n\nfor (const price of [1, 2, 3, 4, 5, 6]) {\n\tconst sale = { price };\n\tsold.push(sale);\n}\n\nconsole.log(sold.length + \" sold, \" + existsSync(\"evaluated.txt\"));\n"
	});

	const stopped = await ask("debug.start", {
		"program": "prices.ts",
		"breakpoints": [
			{ "line": 6, "logMessage": "at {price}: {missing}", "condition": "price < 3" },
			{ "line": 7, "condition": "sale.price > 2", "hitCount": "== 3" }
		]
	});

	assert.equal(stopped.line, 7);
	assert.deepEqual(stopped.output, ["at 1: {missing is not defined}", "at 2: {missing is not defined}"]);
	assert.deepEqual(await ask("debug.evaluate", { "expression": "sold.map((each) => each.price * 10)" }), {
		"value": "Array(4)",
		"properties": [10, 20, 30, 40].map((value, index) => ({ "name": String(index), "value": String(value) }))
	});
	assert.deepEqual(await ask("debug.evaluate", { "expression": "sale.price = 50" }), { "value": "50" });
	await assert.rejects(ask("debug.evaluate", { "expression": "sale.cost.pence" }), /Cannot read properties of undefined \(reading 'pence'\)/u);
	// (what the policy would ask about is refused, as the program's stopped already)
	await assert.rejects(ask("debug.evaluate", { "expression": "writeFileSync(\"evaluated.txt\", \"\")" }));
	assert.deepEqual((await ask("debug.evaluate", { "expression": "sale" })).properties, [{ "name": "price", "value": "50" }]);

	const ended = await ask("debug.step", { "action": "continue" });

	assert.equal(ended.state, "terminated");
	assert.equal(ended.output.at(-1), "6 sold, false");
	await ask("debug.breakpoints", { "program": "prices.ts", "lines": [] });
});

test("asked to, a session stops where the program throws, caught or not, with what it threw, and the next one doesn't", async () => {
	await ask("files.write", {
		"path": "throws.ts",
		"content": "function priceOf(text: string) {\n\tif (text === \"\") {\n\t\tthrow new RangeError(\"No price.\");\n\t}\n\n\treturn Number(text);\n}\n\ntry {\n\tpriceOf(\"\");\n} catch {\n\tconsole.log(\"caught\");\n}\n\npriceOf(\"\");\n"
	});

	const caught = await ask("debug.start", { "program": "throws.ts", "exceptions": "all" });

	assert.deepEqual({ ...where(caught), "thrown": caught.thrown }, {
		"state": "stopped",
		"reason": "exception",
		"line": 3,
		"code": "\t\tthrow new RangeError(\"No price.\");",
		"thrown": "RangeError: No price."
	});
	assert.deepEqual(caught.output, []);
	assert.ok(caught.locals.some(({ name, value }) => name === "text" && value === "\"\""), JSON.stringify(caught.locals));
	await ask("debug.stop");

	const uncaught = await ask("debug.start", { "program": "throws.ts", "exceptions": "uncaught" });

	assert.equal(uncaught.reason, "exception");
	assert.deepEqual(uncaught.output, ["caught"]);
	await ask("debug.stop");
	assert.equal((await ask("debug.start", { "program": "throws.ts" })).state, "terminated");
});
