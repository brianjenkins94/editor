import type { Logger } from "@brianjenkins94/util/logger";
import type { Environment, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { ReachRecord, TestReach } from "@brianjenkins94/util/silo/reach";
import type { SpecResult } from ".";
import { envelopeLine, testId, userSlug } from "@brianjenkins94/util/silo/evidence";
import { lastRunReachPath, runsPath } from "@brianjenkins94/util/silo/layout";
import { parseReach, reachRecord, testsOf } from "@brianjenkins94/util/silo/reach";
import { fs } from "@zenfs/core";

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

	return safari === undefined
		? "unknown"
		: `webkit-${safari}`;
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

	return platform.includes("linux")
		? "linux"
		: "unknown";
}

export function environment(): Environment {
	const agent = (navigator as Navigator & { "userAgentData"?: UserAgentData }).userAgentData;
	const memory = (navigator as Navigator & { "deviceMemory"?: number }).deviceMemory;

	return {
		"runtime": "preview",
		"engine": engineOf(navigator.userAgent, agent),
		"os": osOf(navigator.userAgent.toLowerCase(), (agent?.platform ?? navigator.platform).toLowerCase()),
		"cores": navigator.hardwareConcurrency,
		...memory === undefined
			? {}
			: { "memoryGb": memory },
		"name": "default"
	};
}

export function readText(path: string) {
	return fs.existsSync(path)
		? fs.readFileSync(path, "utf8")
		: "";
}

export async function keepReach(root: string, replaced: (test: TestReach) => boolean, tests: TestReach[], at: string): Promise<ReachRecord> {
	const reach = `${root}/${lastRunReachPath()}`;
	const last = fs.existsSync(reach)
		? parseReach(readText(reach))
		: undefined;
	const record = reachRecord([
		...last === undefined
			? []
			: testsOf(last).filter((test) => !replaced(test)),
		...tests
	], at);

	await fs.promises.mkdir(reach.slice(0, reach.lastIndexOf("/")), { "recursive": true });
	await fs.promises.writeFile(reach, JSON.stringify(record, undefined, 2) + "\n");

	return record;
}

export async function keepEnvelope(root: string, run: Pick<RunEnvelope, "id" | "title" | "entry" | "startedAt" | "endedAt" | "exit" | "tests">): Promise<{ "run": RunEnvelope; "kept": string }> {
	const user = userSlug(readText(`${root}/.git/config`)) ?? "local";
	const envelope: RunEnvelope = {
		"type": "run",
		"id": run.id,
		"title": run.title,
		"entry": run.entry,
		"cwd": "",
		"startedAt": run.startedAt,
		"endedAt": run.endedAt,
		"exit": run.exit,
		"user": user,
		"environment": environment(),
		"files": {},
		...run.tests === undefined
			? {}
			: { "tests": run.tests }
	};
	const kept = `${root}/${runsPath(user)}`;

	await fs.promises.mkdir(kept.slice(0, kept.lastIndexOf("/")), { "recursive": true });
	await fs.promises.appendFile(kept, envelopeLine(envelope));

	return { "run": envelope, "kept": kept };
}

export async function keepRun(root: string, path: string, startedAt: string, results: SpecResult[], parent: Logger): Promise<RunEnvelope> {
	using span = parent.span("editor.spec.run.keep", { "path": path });

	const entry = path.slice(root.length + 1);
	const { run, kept } = await keepEnvelope(root, {
		"id": crypto.randomUUID(),
		"title": `Run Spec ${entry}`,
		"entry": entry,
		"startedAt": startedAt,
		"endedAt": new Date().toISOString(),
		"exit": results.some((result) => result.outcome === "fail")
			? 1
			: 0,
		"tests": results.map((result) => ({
			"id": testId(entry, result.titles),
			"outcome": result.outcome
		}))
	});

	const record = await keepReach(root, (test) => test.file === entry, results.map((result) => ({
		"file": entry,
		"name": result.titles.join(" › "),
		"ran": result.ran ?? {}
	})), run.endedAt);

	span.end({ "kept": kept, "tests": run.tests.length, "files": Object.keys(record.files).length });

	return run;
}
