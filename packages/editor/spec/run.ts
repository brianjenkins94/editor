import type { SpecResult } from ".";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Environment, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import { envelopeLine, testId, userSlug } from "@brianjenkins94/util/silo/evidence";
import { lastRunReachPath, runsPath } from "@brianjenkins94/util/silo/layout";
import { fs } from "@zenfs/core";

type TestRuns = (number | [number, number])[];

export interface ReachRecord {
	"version": 3;
	"at": string;
	"tests": { "file": string; "name": string }[];
	"files": Record<string, Record<string, TestRuns>>;
}

interface TestReach { "file": string; "name": string; "ran": Record<string, number[]> }

function runsOf(indices: number[]): TestRuns {
	const runs: TestRuns = [];

	for (const index of [...new Set(indices)].toSorted((one, other) => one - other)) {
		const last = runs.at(-1);
		const end = Array.isArray(last) ? last[1] : last;

		if (end !== undefined && index === end + 1) {
			runs[runs.length - 1] = [Array.isArray(last) ? last[0] : end, index];
		} else {
			runs.push(index);
		}
	}

	return runs;
}

function testsIn(runs: TestRuns) {
	return runs.flatMap((run) => (Array.isArray(run) ? Array.from({ "length": run[1] - run[0] + 1 }, (_, offset) => run[0] + offset) : [run]));
}

export function reachRecord(tests: TestReach[], at: string): ReachRecord {
	const sorted = tests.toSorted((one, other) => one.file.localeCompare(other.file) || one.name.localeCompare(other.name));
	const files: Record<string, Map<number, number[]>> = {};

	for (const [index, test] of sorted.entries()) {
		for (const [file, lines] of Object.entries(test.ran)) {
			files[file] ??= new Map();

			for (const line of lines) {
				files[file].set(line, [...files[file].get(line) ?? [], index]);
			}
		}
	}

	return {
		"version": 3,
		"at": at,
		"tests": sorted.map(({ file, name }) => ({ "file": file, "name": name })),
		"files": Object.fromEntries(Object.entries(files).toSorted(([one], [other]) => one.localeCompare(other)).map(([file, lines]) => [file, Object.fromEntries([...lines].toSorted(([one], [other]) => one - other).map(([line, ran]) => [String(line), runsOf(ran)]))]))
	};
}

export function testsOf(record: ReachRecord): TestReach[] {
	const tests = record.tests.map((test) => ({ ...test, "ran": {} as Record<string, number[]> }));

	for (const [file, lines] of Object.entries(record.files)) {
		for (const [line, runs] of Object.entries(lines)) {
			for (const index of testsIn(runs)) {
				(tests[index].ran[file] ??= []).push(Number(line));
			}
		}
	}

	return tests;
}

interface UserAgentData { "brands"?: { "brand": string; "version": string }[]; "platform"?: string }

function engineOf(ua: string, agent: UserAgentData | undefined) {
	const chromium = agent?.brands?.find((brand) => brand.brand === "Chromium")?.version ?? /Chrom(?:e|ium)\/(\d+)/u.exec(ua)?.[1];
	const firefox = /Firefox\/(\d+)/u.exec(ua)?.[1];
	const safari = /Version\/(\d+)(?:\D.*)?Safari/u.exec(ua)?.[1];

	if (chromium !== undefined) {
		return `chromium-${chromium}`;
	}

	if (firefox !== undefined) {
		return `firefox-${firefox}`;
	}

	return safari === undefined ? "unknown" : `webkit-${safari}`;
}

function osOf(ua: string, platform: string) {
	if (ua.includes("android")) {
		return "android";
	}

	if (/iphone|ipad/u.test(ua)) {
		return "ios";
	}

	if (platform.startsWith("mac")) {
		return "macos";
	}

	if (platform.startsWith("win")) {
		return "windows";
	}

	return platform.includes("linux") ? "linux" : "unknown";
}

function environment(): Environment {
	const agent = (navigator as Navigator & { "userAgentData"?: UserAgentData }).userAgentData;
	const memory = (navigator as Navigator & { "deviceMemory"?: number }).deviceMemory;

	return {
		"runtime": "preview",
		"engine": engineOf(navigator.userAgent, agent),
		"os": osOf(navigator.userAgent.toLowerCase(), (agent?.platform ?? navigator.platform).toLowerCase()),
		"cores": navigator.hardwareConcurrency,
		...memory === undefined ? {} : { "memoryGb": memory },
		"name": "default"
	};
}

function readText(path: string) {
	return fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "";
}

export async function keepRun(root: string, path: string, startedAt: string, results: SpecResult[], parent: Logger): Promise<RunEnvelope> {
	using span = parent.span("editor.spec.run.keep", { "path": path });

	const entry = path.slice(root.length + 1);
	const user = userSlug(readText(`${root}/.git/config`)) ?? "local";
	const run: RunEnvelope = {
		"type": "run",
		"id": crypto.randomUUID(),
		"title": `Run Spec ${entry}`,
		"entry": entry,
		"cwd": "",
		"startedAt": startedAt,
		"endedAt": new Date().toISOString(),
		"exit": results.some((result) => result.outcome === "fail") ? 1 : 0,
		"user": user,
		"environment": environment(),
		"files": {},
		"tests": results.map((result) => ({ "id": testId(entry, result.titles), "outcome": result.outcome }))
	};
	const kept = `${root}/${runsPath(user)}`;

	await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
	await fs.promises.appendFile(kept, envelopeLine(run));

	const reach = `${root}/${lastRunReachPath()}`;
	const others = fs.existsSync(reach) ? testsOf(JSON.parse(readText(reach)) as ReachRecord).filter((test) => test.file !== entry) : [];
	const record = reachRecord([...others, ...results.map((result) => ({ "file": entry, "name": result.titles.join(" › "), "ran": result.ran ?? {} }))], run.endedAt);

	await fs.promises.mkdir(reach.slice(0, reach.lastIndexOf("/")), { "recursive": true });
	await fs.promises.writeFile(reach, JSON.stringify(record) + "\n");

	span.end({ "kept": kept, "tests": run.tests.length, "files": Object.keys(record.files).length });

	return run;
}
