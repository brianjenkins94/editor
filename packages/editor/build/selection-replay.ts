import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { lastRunReachPath } from "@brianjenkins94/util/silo/layout";
import { isTestFile, selectionOf, staticsOf } from "../shared/test-selection";

type Runs = (number | [number, number])[];

interface Replayed {
	"commit": string;
	"tests": number;
	"everything": boolean;
	"fallbacks": { "path": string; "why": string; "by"?: string; "tests": number }[];
}

const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;

export function reachById(record: { "tests": { "file": string; "name": string }[]; "files": Record<string, Record<string, Runs>> }): Record<string, Record<string, [number, number][]>> {
	const ids = record.tests.map(({ file, name }) => `${file} › ${name}`);
	const reach: Record<string, Record<string, [number, number][]>> = Object.fromEntries(ids.map((id, index) => [id, { [record.tests[index].file]: [[0, 0]] }]));

	for (const [file, lines] of Object.entries(record.files)) {
		for (const [line, runs] of Object.entries(lines)) {
			for (const run of runs) {
				const [from, to] = Array.isArray(run) ? run : [run, run];

				for (let index = from; index <= to; index += 1) {
					(reach[ids[index]][file] ??= []).push([Number(line), Number(line)]);
				}
			}
		}
	}

	return reach;
}

export function replaySelection(repo: string, count = 80): Replayed[] {
	const git = (...args: string[]): string => execFileSync("git", args, { "cwd": repo, "encoding": "utf8", "maxBuffer": 1 << 28 });
	const reach = reachById(JSON.parse(fs.readFileSync(path.join(repo, lastRunReachPath()))));
	const all = Object.keys(reach).length;
	const tracked = git("ls-files").split("\n").filter((file) => file !== "" && !file.includes("node_modules/"));
	const textOf = (file: string): string => {
		try {
			return fs.readFileSync(path.join(repo, file));
		} catch {
			return "";
		}
	};
	const statics = staticsOf(new Map(tracked.filter((file) => CODE.test(file)).map((file) => [file, textOf(file)])), new Map(tracked.filter((file) => file.endsWith("package.json")).map((file) => [file, textOf(file)])), isTestFile);
	const renames = new Map<string, string>();
	const commits = git("log", "--first-parent", `-${String(count)}`, "--format=@%h", "--name-status", "-M").split("@").filter((block) => block.trim() !== "").map((block) => {
		const [commit, ...lines] = block.trim().split("\n");
		const files = lines.filter((line) => line !== "").map((line) => line.split("\t")).flatMap(([status, from, to]) => {
			if (status.startsWith("R")) {
				renames.set(from, to);

				return [to];
			}

			return status === "D" ? [] : [from];
		});

		return { "commit": commit, "files": files };
	});
	const now = (file: string): string => {
		const seen = new Set<string>();
		let at = file;

		while (renames.has(at) && !seen.has(at)) {
			seen.add(at);
			at = renames.get(at) ?? at;
		}

		return at;
	};

	return commits.map(({ commit, files }) => {
		const { tests, why } = selectionOf(files.map((file) => ({ "path": now(file) })), reach, isTestFile, statics);

		return {
			"commit": commit,
			"tests": tests.size,
			"everything": tests.size === all,
			"fallbacks": why.filter((each) => each.by !== undefined)
		};
	});
}

if (isEntry(import.meta)) {
	const count = Number(process.argv[2] ?? 80);
	const replayed = replaySelection(path.resolve(import.meta.dirname, "..", "..", ".."), count);
	const sizes = replayed.map(({ tests }) => tests).toSorted((one, other) => one - other);

	for (const { commit, tests, everything, fallbacks } of replayed) {
		if (everything || fallbacks.length > 0) {
			console.log(`${commit} ${everything ? "everything" : String(tests)}  ${fallbacks.map((each) => `${each.path} (${each.why}, by ${String(each.by)}: ${String(each.tests)})`).join("; ")}`);
		}
	}

	console.log(`${String(replayed.filter(({ everything }) => everything).length)} of ${String(replayed.length)} commits run every test; the median runs ${String(sizes[Math.floor(sizes.length / 2)])}.`);
}
