import type { Profiler } from "node:inspector";
// eslint-disable-next-line ts/no-restricted-imports -- this loads in every program profiled: the wrapper would load with it
import * as fs from "node:fs";
import { findSourceMap } from "node:module";
import * as path from "node:path";
import * as url from "node:url";

// What a profiled Node loads before its program, so it needs nothing but Node, which reads it without tsx.

// Where a program's time went: each place in a file's source, and the time it took there.
export interface Sampled { "file": string; "line": number; "column": number; "ms": number }

const INTERVAL_US = 1000;

// (where this is, and its published copy where that is)
export const PRELOAD = import.meta.url;

// Each function's time, at its place in its source: a module tsx compiled has a map back to it. What it called outside the
// program's own code, a package's or Node's, is its time too.
function sampled({ nodes, samples, timeDeltas }: Profiler.Profile): Sampled[] {
	const own = (node: Profiler.ProfileNode) => node.callFrame.url.startsWith("file:") && node.callFrame.url !== PRELOAD && !node.callFrame.url.includes("/node_modules/");
	const byId = new Map(nodes.map((node) => [node.id, node]));
	const callers = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id])));
	const ms = new Map<number, number>();

	for (const [index, id] of samples.entries()) {
		let at = id;

		while (at !== undefined && !own(byId.get(at))) {
			at = callers.get(at);
		}

		if (at !== undefined) {
			ms.set(at, (ms.get(at) ?? 0) + timeDeltas[index] / 1000);
		}
	}

	return nodes.filter((node) => ms.has(node.id)).map(function(node) {
		const { lineNumber, columnNumber } = node.callFrame;
		const entry = findSourceMap(node.callFrame.url)?.findEntry(lineNumber, columnNumber);

		return {
			"file": url.fileURLToPath(node.callFrame.url),
			"line": entry !== undefined && "originalLine" in entry
				? entry.originalLine
				: lineNumber,
			"column": entry !== undefined && "originalColumn" in entry
				? entry.originalColumn
				: columnNumber,
			"ms": ms.get(node.id)
		};
	});
}

// In a process a test file's run started: the one running the file is profiled until it exits, and what else it starts isn't.
async function profile(folder: string): Promise<void> {
	const entries: string[] = JSON.parse(fs.readFileSync(path.join(folder, "entries.json"), "utf8"));
	const entry = process.argv.slice(1).map((argument) => path.resolve(argument)).find((argument) => entries.includes(argument));

	if (entry === undefined) {
		return;
	}

	const { Session } = await import("node:inspector");
	const session = new Session();

	session.connect();
	session.post("Profiler.enable");
	session.post("Profiler.setSamplingInterval", { "interval": INTERVAL_US });
	session.post("Profiler.start");

	process.on("exit", function() {
		session.post("Profiler.stop", function(error, stopped) {
			if (error === null) {
				fs.writeFileSync(path.join(folder, process.pid + ".json"), JSON.stringify({
					"entry": entry,
					"sampled": sampled(stopped.profile)
				}));
			}
		});
	});
}

if (process.env["SILO_PROFILE"] !== undefined) {
	await profile(process.env["SILO_PROFILE"]);
}
