/**
 * What a file's tests notice broken (`tests.notice`, runs_notice's): each statement they run left out in turn.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/tests-notice.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, sharedSession } from "../architecture-harness";

const session = sharedSession("tests-notice");
const notice = async (file: string) => session.request("tests.notice", { "file": file }, 300_000);

test("a test that notices nothing left out is a drop candidate, and a run without a statement reaches nothing", async () => {
	await session.request("files.write", { "path": "notice/package.json", "content": "{ \"name\": \"notice\" }\n" }, 30_000);
	// (without its guard it writes to the workspace, and without its count it never ends)
	await session.request("files.write", { "path": "notice/count.mjs", "content": `import * as fs from "node:fs";

export function next(at) {
	at += 1;

	return at;
}

export function count(to, save) {
	let at = 0;

	while (at < to) {
		at += 1;
	}

	if (save !== true) {
		return at;
	}

	fs.writeFileSync("/workspace/notice/saved.txt", String(at));

	return at;
}
` }, 30_000);
	const tests = `import assert from "node:assert";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { count, next } from "./count.mjs";

test("counts", () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "notice-"));

	fs.writeFileSync(path.join(folder, "to"), "3");
	assert.equal(count(Number(fs.readFileSync(path.join(folder, "to"), "utf8"))), 3);
});

test("saves nothing", () => {
	count(0);
});

test("asserts nothing", () => {
	next(0);
});
`;

	await session.request("files.write", { "path": "notice/count.test.mjs", "content": tests }, 30_000);

	// (green once, so the runs kept say it's one to doubt)
	const green = await session.request("run.file", { "path": "notice/count.test.mjs" }, 120_000);

	assert.equal(green.exit, 0, JSON.stringify(green));

	// (a run is kept just after it's answered)
	let doubted: { "tests": string[]; "runs": number; "versions": number } | undefined;

	for (const until = Date.now() + 20_000; doubted === undefined && Date.now() < until;) {
		await new Promise((resolve) => { setTimeout(resolve, 500); });
		doubted = (await session.request("tests.suspects", undefined, 60_000)).suspects.find((each) => each.file === "notice/count.test.mjs");
	}

	assert.deepEqual([doubted?.tests.length, doubted?.runs, doubted?.versions], [3, 1, 1]);

	await session.request("files.write", { "path": "notice/count.test.mjs", "content": tests + `
test("starts nothing", () => {
	assert.throws(() => execFileSync("touch", ["/workspace/notice/touched.txt"]), { "code": "ENOSYS" });
});
` }, 30_000);

	const noticed = await notice("notice/count.test.mjs");

	assert.deepEqual(noticed.drop, ["notice/count.test.mjs#asserts nothing"], JSON.stringify(noticed));
	assert.match(noticed.tests[0].noticed, /^notice\/count\.mjs:\d+$/u);
	// (without its guard, what it did was refused)
	assert.equal(noticed.tests[1].noticed, "notice/count.mjs:16");
	assert.equal(noticed.tests[2].tried, 2);
	assert.match(String(noticed.tests[3].unchecked), /none of its package's code/u);

	for (const path of ["notice/saved.txt", "notice/touched.txt"]) {
		await assert.rejects(session.request("files.read", { "path": path }, 30_000));
	}

	// (none of the runs it tried is kept, as what they ran isn't what the code does: only the one before it, and what it
	// found, so what it settled isn't doubted again)
	const kept = (await linesAt(session, ".silo/local/raw/*.jsonl")).filter((line) => String(line.entry).includes("notice/"));

	assert.deepEqual(kept.map((line) => line.entry), ["notice/count.test.mjs", "notice:notice/count.test.mjs"]);

	const { suspects, drop } = await session.request("tests.suspects", undefined, 60_000);

	assert.deepEqual(drop, noticed.drop);
	assert.equal(suspects.some((each) => each.file === "notice/count.test.mjs"), false);
});

test("a module's inline tests are one test, of the module outside them", async () => {
	await session.request("files.write", { "path": "notice/inline.ts", "content": `import { pathToFileURL } from "node:url";

const isEntry = (meta: ImportMeta) => meta.url === pathToFileURL(process.argv[1]).href;

export function twice(value: number) {
	return value * 2;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	assert.equal(twice(2), 4);
}
` }, 30_000);

	const noticed = await notice("notice/inline.ts");

	assert.deepEqual(noticed.tests, [
		{ "id": "notice/inline.ts#", "statements": 1, "tried": 1, "noticed": "notice/inline.ts:6" }
	], JSON.stringify(noticed));
});

test("a failure nothing waits for fails the run, as Node's does, so an inline test in an async function notices", async () => {
	await session.request("files.write", { "path": "notice/unwaited.mjs", "content": `import { pathToFileURL } from "node:url";

const isEntry = (meta) => meta.url === pathToFileURL(process.argv[1]).href;

export function twice(value) {
	return value * 2;
}

if (isEntry(import.meta)) {
	void (async function() {
		const { strict: assert } = await import("node:assert");

		assert.equal(twice(2), 4);
	})();
}
` }, 30_000);
	assert.equal((await notice("notice/unwaited.mjs")).tests[0].noticed, "notice/unwaited.mjs:6");

	// (one the program's process hears doesn't end it)
	await session.request("files.write", { "path": "notice/heard.mjs", "content": "process.on(\"unhandledRejection\", (error) => console.log(\"heard\", error.message));\nPromise.reject(new Error(\"late\"));\nsetTimeout(() => console.log(\"on\"), 20);\n" }, 30_000);

	const heard = await session.request("run.file", { "path": "notice/heard.mjs" }, 60_000);

	assert.equal(heard.exit, 0, JSON.stringify(heard));
	assert.match(JSON.stringify(heard.output), /heard late.*on/u);

	// (a package's own ends it too, saying which: Vite's dependency bundle failed so, and its server served nothing after)
	await session.request("files.write", { "path": "notice/node_modules/late/package.json", "content": "{ \"name\": \"late\", \"version\": \"1.0.0\" }\n" }, 30_000);
	await session.request("files.write", { "path": "notice/node_modules/late/index.js", "content": "exports.start = () => { setTimeout(() => Promise.reject(new Error(\"a package's\")), 0); };\n" }, 30_000);
	await session.request("files.write", { "path": "notice/package.mjs", "content": "import { start } from \"late\";\n\nstart();\nsetTimeout(() => console.log(\"on\"), 2000);\n" }, 30_000);

	const ended = await session.request("run.file", { "path": "notice/package.mjs" }, 60_000);

	assert.equal(ended.exit, 1, JSON.stringify(ended));
	assert.match(JSON.stringify(ended.output), /a package's/u);
});
