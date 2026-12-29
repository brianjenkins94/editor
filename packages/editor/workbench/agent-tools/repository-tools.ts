import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { WorkspaceChange } from "../../shared/workspace-changes";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { serve } from "@brianjenkins94/hub";
import { PAGE_TOOL_NAME } from "@brianjenkins94/observability";
import * as fs from "@brianjenkins94/util/fs";
import { runInSession, sharedBuffer } from "../../run/session";
import { EVAL_DIR, evaluated } from "../../shared/evaluated";
import { REPOSITORY_TOOL_CALL, REPOSITORY_TOOLS, REPOSITORY_TOOLS_CHANGED } from "../../shared/repository-tools";
import { WORKSPACE_CHANGED } from "../../shared/workspace-changes";
import { loading } from "../programs/doing";

// Where a repository's tools are, as this one's own are laid out (F-139).
const TOOLS = "**/tools/*/tools.ts";
const TOOLS_FILE = /\/tools\/[^/]+\/tools\.ts$/u;
const NOT_THERE = "**/{node_modules,dist,docs,.git,.silo}/**";
// (how long after a change its tools are read again, so a burst of saves reads them once)
const SAVED = 250;
// (how long reading them may take: a package the run needs is fetched first)
const DESCRIBE_MS = 120_000;

// A tool as its file says it, or why the file's couldn't be read.
interface Described { "file": string; "name": string; "description": string; "inputSchema": Record<string, unknown> }
interface Failed { "file": string; "error": string }

// (a program the editor writes says its answer in a line starting with a mark of its own; the rest is what the tools log)
function describing(files: string[], mark: string): string {
	return `import { z } from "zod";

const said = [];

for (const file of ${JSON.stringify(files)}) {
	try {
		const { "default": tools } = await import(file);

		for (const tool of [tools].flat()) {
			if (typeof tool?.name === "string" && typeof tool.handler === "function") {
				said.push({ "file": file, "name": tool.name, "description": tool.config.description, "inputSchema": z.toJSONSchema(z.object(tool.config.inputSchema ?? {}), { "io": "input" }) });
			}
		}
	} catch (error) {
		said.push({ "file": file, "error": String(error?.message ?? error) });
	}
}

console.log(${JSON.stringify(mark)} + JSON.stringify(said));
process.exit(0);
`;
}

const CALLED = "const answer = await tool.handler(";

function calling(file: string, name: string, args: unknown, mark: string): string {
	return `import { z } from "zod";
import * as loaded from ${JSON.stringify(file)};

const tool = [loaded.default].flat().find((each) => each?.name === ${JSON.stringify(name)});
const args = z.object(tool.config.inputSchema ?? {}).parse(JSON.parse(${JSON.stringify(JSON.stringify(args))}));
const cannot = (what) => () => { throw new Error("A repository's tool can't " + what + "."); };
const context = { "signal": new AbortController().signal, "elicit": cannot("ask for input"), "confirm": cannot("ask the person"), "addTool": cannot("add tools"), "updateTool": cannot("update tools"), "progress": () => undefined, "confidence": () => undefined };
${CALLED}args, context);
console.log(${JSON.stringify(mark)} + JSON.stringify(answer));
process.exit(0);
`;
}

// A repository's own agent tools (F-139): found by where they are, read by a run that loads them, and read again as one's
// saved. Each call is a run of its own, a debug session as every run is (D-15), stopped at none of the person's
// breakpoints; or, to step through it, one that stops where the tool's own code starts.
export function installRepositoryTools(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, hub: Hub, parent: Logger): void {
	const output = vscode.window.createOutputChannel("Agent Tools");
	const known = new Map<string, Described[]>();
	const failed = new Set<string>();
	let reading = Promise.resolve();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let changed = new Set<string>();

	// (the first file's, by path, where two name a tool the same)
	function tools(): Described[] {
		const byName = new Map<string, Described>();

		for (const [, described] of [...known].toSorted(([one], [other]) => one.localeCompare(other))) {
			for (const tool of described) {
				if (byName.has(tool.name)) {
					output.appendLine(`${tool.file}: ${tool.name} is already ${byName.get(tool.name).file}'s, so this one isn't served.`);
				} else {
					byName.set(tool.name, tool);
				}
			}
		}

		return [
			...byName.values()
		];
	}

	// The editor's own program over a tool's file, and what it answered.
	async function run(title: string, program: (mark: string) => string, launched: { "unlisted"?: true; "agent"?: true; "live"?: true; "step"?: boolean }, signal: AbortSignal): Promise<unknown> {
		sharedBuffer(buffer);

		const mark = crypto.randomUUID();
		const { path, text } = evaluated(program(mark), false, true);
		const stopped = Promise.withResolvers<void>();
		let answer: { "said": unknown } | undefined;

		signal.addEventListener("abort", () => { stopped.resolve(); }, { "once": true });

		try {
			await fs.mkdir(EVAL_DIR, { "recursive": true });
			await fs.writeFile(path, text);

			const ended = await runInSession(vscode, path, {
				"title": title,
				// (a run that's given its id is listed by whoever gave it)
				...launched.unlisted === true && { "run": mark },
				"running": {
					"write": function(_stream, data) {
						for (const line of data.split(/(?<=\n)/u)) {
							if (line.startsWith(mark)) {
								const said = line.slice(mark.length).trimEnd();

								// (nothing, for a tool that returns undefined)
								answer = {
									"said": said === "undefined"
										? undefined
										: JSON.parse(said)
								};
							} else {
								output.append(line);
							}
						}
					},
					"stopped": stopped.promise
				},
				...launched.agent === true
					? { "agent": true }
					: {},
				...launched.live === true
					? { "live": true }
					: {},
				...launched.step === true
					? {
							"enter": text.split("\n").findIndex((line) => line.startsWith(CALLED))
						}
					: {}
			}, { "quiet": launched.step !== true });

			if (answer !== undefined) {
				return answer.said;
			}

			throw new Error(ended.stopped === true
				? `${title} was stopped before it answered.`
				: ended.error ?? `${title} ended without an answer.`);
		} finally {
			await fs.rm(path, { "force": true }).catch(() => undefined);
		}
	}

	async function describe(files: string[]): Promise<void> {
		using span = parent.span("editor.workbench.agent-tools.repository-tools.describe", { "files": files.length });

		if (files.length > 0) {
			// (live, so what a file does as it loads asks nothing, and writes nothing: D-17)
			const describes = run("Agent tools", (mark) => describing(files, mark), { "unlisted": true, "agent": true, "live": true }, AbortSignal.timeout(DESCRIBE_MS));

			loading("Reading the repository's agent tools", describes);

			const said = await describes
				.catch((error: unknown) => files.map((file) => ({
					"file": file,
					"error": failureText(error)
				}))) as (Described | Failed)[];

			for (const file of files) {
				known.delete(file);
				failed.delete(file);
			}

			for (const each of said) {
				if ("error" in each) {
					failed.add(each.file);
					output.appendLine(`${each.file}: ${each.error}`);
					span.warn("a repository's tools couldn't be read", { "file": each.file, "error": each.error });
				} else if (PAGE_TOOL_NAME.test(each.name)) {
					known.set(each.file, [
						...known.get(each.file) ?? [],
						each
					]);
				} else {
					output.appendLine(`${each.file}: a tool's name is lowercase letters, digits and _, starting with a letter, so ${each.name} isn't served.`);
				}
			}
		}

		hub.publish(REPOSITORY_TOOLS_CHANGED);
	}

	function read(files: () => string[] | Promise<string[]>): void {
		reading = reading.then(async () => describe(await files())).catch(function(error: unknown) {
			parent.error("a repository's tools couldn't be read", {
				"error": failureText(error)
			});
		});
	}

	serve(hub, REPOSITORY_TOOLS, () => tools().map(({ name, description, inputSchema }) => ({ "name": name, "description": description, "inputSchema": inputSchema })));
	serve(hub, REPOSITORY_TOOL_CALL, async function(sent, { signal }) {
		const { name, args, step } = sent as { "name": string; "args": Record<string, unknown>; "step"?: boolean };
		const tool = tools().find((each) => each.name === name);

		if (tool === undefined) {
			throw new Error(`The repository has no tool ${name} now.`);
		}

		return run(`Tool ${name}`, (mark) => calling(tool.file, name, args, mark), step === true
			? { "step": true }
			: { "agent": true }, signal);
	});
	hub.subscribe(WORKSPACE_CHANGED, function(data) {
		for (const { path, type } of data as WorkspaceChange[]) {
			if (type === "deleted") {
				for (const file of known.keys()) {
					if (file === path || file.startsWith(path + "/")) {
						changed.add(file);
					}
				}
			} else if (TOOLS_FILE.test(path) && !/\/(?:node_modules|dist|docs|\.git|\.silo)\//u.test(path)) {
				changed.add(path);
			} else if (path.endsWith("/package.json") && !path.includes("/node_modules/")) {
				// (a package one was missing may be declared now)
				for (const file of failed) {
					changed.add(file);
				}
			}
		}

		if (changed.size > 0) {
			clearTimeout(timer);
			timer = setTimeout(function() {
				const files = [...changed];

				changed = new Set();
				read(function() {
					for (const file of files.filter((each) => !fs.existsSync(each))) {
						known.delete(file);
						failed.delete(file);
					}

					return files.filter((each) => fs.existsSync(each));
				});
			}, SAVED);
		}
	});
	read(async () => (await vscode.workspace.findFiles(TOOLS, NOT_THERE)).map((uri) => uri.path).toSorted());
}
