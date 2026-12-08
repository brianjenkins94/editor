import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { test } from "node:test";

import { sharedSession } from "./architecture-harness.mjs";

const session = sharedSession("probe-run-file");
const FILES = (process.env.PROBE_FILES ?? "").split(",").filter((file) => file !== "");
const SEED = (process.env.PROBE_SEED ?? "").split(",").filter((each) => each !== "");
const ROOT = new URL("../../../", import.meta.url);

test("run each module's inline tests in the editor", async () => {
	const seeded = execFileSync("git", ["ls-files", ...SEED], { "cwd": ROOT, "encoding": "utf8" }).split("\n").filter((file) => file !== "" && !file.includes("/vendor/"));

	for (const file of seeded) {
		const content = fs.readFileSync(new URL(file, ROOT), "utf8");

		if (content.length < 256 * 1024) {
			await session.request("files.write", { "path": file, "content": content }, 30_000);
		}
	}

	for (const [file, content] of Object.entries(JSON.parse(process.env.PROBE_WRITE ?? "{}"))) {
		await session.request("files.write", { "path": file, "content": content }, 30_000);
	}

	console.log("PROBE seeded " + String(seeded.length));

	let pins;

	for (let tries = process.env.PROBE_NOWAIT === undefined ? 0 : 120; tries < 120 && pins === undefined; tries++) {
		for (const at of [".silo/versions.json", ".silo/local/versions.json"]) {
			try {
				const read = await session.request("files.read", { "path": at }, 10_000);

				pins ??= JSON.stringify(read).includes("@brianjenkins94/util") ? at : undefined;
			} catch {}
		}

		if (pins === undefined) {
			await new Promise((resolve) => { setTimeout(resolve, 1000); });
		}
	}

	console.log("PROBE pins " + String(pins));

	for (const file of FILES) {
		const started = Date.now();
		let answer;

		try {
			answer = process.env.PROBE_DIRECT === undefined
				? await session.runTests([file])
				: await session.request("run.file", { "path": file }, 330_000);
		} catch (error) {
			answer = { "error": String(error) };
		}

		console.log("PROBE " + JSON.stringify({ "file": file, "ms": Date.now() - started, "answer": answer }).slice(0, 4000));
	}

	if (process.env.PROBE_REACH !== undefined) {
		for (const at of (await session.request("files.glob", { "pattern": ".silo/evidence/*/*.jsonl" }, 30_000)).files) {
			const text = JSON.stringify(await session.request("files.read", { "path": at }, 30_000));

			console.log("PROBE " + JSON.stringify({ "reach": at, "ways": [...new Set(text.match(/.{0,160}run\|[^\\]*/g) ?? [])] }));
		}
	}
});
