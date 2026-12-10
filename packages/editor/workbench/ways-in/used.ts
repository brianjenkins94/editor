import type { Logger } from "@brianjenkins94/util/logger";
import type { Run } from "../runs";
import { isEntry } from "@brianjenkins94/util/env";
import { askRealms, linesRan, markRealms, versionsOf } from "../../shared/coverage";
import { readText } from "../runs";

export interface WaysIn {
	// A way in starting, a command, a hub request or a view, by its kind and name (`command|editor.debugFile`, as silo keys a
	// feature): what to call as it finishes, which asks every realm what ran since it started.
	"ran": (way: string) => () => Promise<void>;
	"keep": () => Promise<void>;
}

// (the file that registers a command, or serves a hub request, by its name as the code spells it)
function registeredIn(root: string, way: string, files: string[]) {
	const [kind, name] = way.split("|");
	const quoted = JSON.stringify(name).replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
	const registers = new RegExp({
		"command": `registerCommand\\(${quoted}`,
		"hub request": `\\bserve\\(\\s*[\\w.]+,\\s*${quoted}`,
		"view": `(?:registerCustomView\\(\\{\\s*"id":\\s*|(?:registerTreeDataProvider|registerWebviewViewProvider|createTreeView)\\(\\s*)${quoted}`
	}[kind], "u");

	return files.find((file) => registers.test(readText(`${root}/${file}`)));
}

// What each way in ran, from its start to its finish, in every realm of its editor, kept as a way in of the one run `start` makes:
// started now if there's a workspace, else at the first keep.
export function waysIn(rootOf: () => string | undefined, start: (root: string) => Run, parent: Logger): WaysIn {
	const used = new Map<string, Record<string, number[]>>();
	let versions: Record<string, string> = {};
	const opened = rootOf();
	let run: Run | undefined = opened === undefined
		? undefined
		: start(opened);
	let changed = false;
	let keeping = false;

	return {
		"ran": function(way) {
			const mark = crypto.randomUUID();

			// This realm's counts as the command starts: the other realms' come over the channel, a moment later.
			(globalThis as { "__evidence"?: { "mark": (mark: string) => void } }).__evidence?.mark(mark);
			const marked = markRealms(mark);

			return async function() {
				const answers = await askRealms({
					"ask": "since",
					"id": mark,
					"realms": marked.stop()
				});
				const ran = linesRan(answers, used.get(way));

				versions = versionsOf(answers, versions);

				if (Object.keys(ran).length > 0) {
					used.set(way, ran);
					changed = true;
				}
			};
		},
		"keep": async function() {
			const root = rootOf();

			if (!changed || keeping || root === undefined) {
				return;
			}

			keeping = true;
			changed = false;
			await parent.span("editor.workbench.ways-in.used.keep", { "ways": used.size }, async function(span) {
				try {
					// A way in of the editor's is one its code registers: VS Code's own commands (the palette's, say) aren't kept.
					const ways = [...used].flatMap(([name, ran]) => {
						const file = registeredIn(root, name, Object.keys(ran));

						return file === undefined
							? []
							: [
									{ "file": file, "name": name, "ran": ran }
								];
					});

					run ??= start(root);
					await run.keep({
						"exit": 0,
						"versions": versions,
						"reach": {
							"tests": ways,
							"replaced": (test) => used.has(test.name)
						}
					});
					span.end({ "ways": ways.length });
				} catch (error) {
					span.error("the ways in used weren't kept", {
						"error": error instanceof Error
							? error.message
							: String(error)
					});
				} finally {
					keeping = false;
				}
			});
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const url = await import("node:url");
	const { runInNewContext } = await import("node:vm");
	const { fs } = await import("@zenfs/core");
	const { log } = await import("@brianjenkins94/util/logger");
	const { localEvidencePath, parseEvidence, reachKey, userSlug } = await import("@brianjenkins94/util/silo/evidence");
	const { runsPath } = await import("@brianjenkins94/util/silo/layout");
	const { instrumented } = await import("../../build/coverage");
	const { codeSpans } = await import("../../test/bablr-stand-in");
	const { startRun } = await import("../runs");

	const REPO = url.fileURLToPath(new URL("../../../../", import.meta.url)).replaceAll("\\", "/").replace(/\/$/u, "");
	const FILE = "packages/editor/workbench/sample-commands.ts";
	// (`return "sampled";` is all the command runs, `return "served";` all the request does and `return "shown";` all the
	// view's body does: the rest ran as the module loaded)
	const SOURCE = "globalThis.commands = {};\n\nconst registerCommand = (name: string, run: () => string) => {\n\tglobalThis.commands[name] = run;\n};\nconst serve = (hub: unknown, name: string, run: () => string) => {\n\tglobalThis.commands[name] = run;\n};\nconst registerCustomView = (view: { \"id\": string; \"renderBody\": () => string }) => {\n\tglobalThis.commands[view.id] = view.renderBody;\n};\n\nregisterCommand(\"editor.sample\", function() {\n\treturn \"sampled\";\n});\n\nregisterCommand(\"editor.other\", function() {\n\treturn \"another\";\n});\n\nserve(globalThis, \"sample.request\", function() {\n\treturn \"served\";\n});\n\nregisterCustomView({\n\t\"id\": \"sample.view\",\n\t\"renderBody\": function() {\n\t\treturn \"shown\";\n\t}\n});\n";
	const code = await instrumented(SOURCE, `${REPO}/${FILE}`);
	const root = await fs.promises.mkdtemp("/ways-in-");

	try {
		await fs.promises.mkdir(`${root}/.git`, { "recursive": true });
		await fs.promises.writeFile(`${root}/.git/config`, "[user]\n\tname = Ann\n\temail = ann@example.com\n");
		await fs.promises.mkdir(`${root}/packages/editor/workbench`, { "recursive": true });
		await fs.promises.writeFile(`${root}/${FILE}`, SOURCE);

		// Two realms of this editor's, each with the module that registers the command, and one of another's.
		Object.assign(globalThis, {
			"__evidence": { "realm": "ours:asking", "mark": () => undefined }
		});

		function realmIn(editor: string) {
			const context: Record<string, unknown> = {
				"name": `(editor ${editor})`,
				"BroadcastChannel": BroadcastChannel,
				"setTimeout": setTimeout,
				"clearTimeout": clearTimeout
			};

			context["globalThis"] = context;
			runInNewContext(code, context);

			return context as { "commands": Record<string, () => string> };
		}

		const realms = [
			realmIn("ours"),
			realmIn("ours")
		];
		const theirs = realmIn("theirs");
		const ways = waysIn(() => root, (at) => startRun(at, {
			"title": "This editor, as used",
			"entry": "packages/editor",
			"runtime": "preview",
			"lasts": true
		}, codeSpans, log), log);
		const command = async (way: string, runs = "editor.sample") => {
			const finished = ways.ran(way);

			// (the mark reaches the realms a moment after it's told)
			await new Promise((resolve) => {
				setTimeout(resolve, 100);
			});

			for (const realm of realms) {
				assert.ok(["sampled", "served", "shown"].includes(realm.commands[runs]()));
			}

			// (theirs, there before the command and started during it)
			for (const realm of [theirs, realmIn("theirs")]) {
				assert.equal(realm.commands["editor.other"](), "another");
			}

			await new Promise((resolve) => {
				setTimeout(resolve, 100);
			});

			const finishing = performance.now();

			await finished();
			// (read as soon as the realms that set its mark answer, not after a second's listening)
			assert.ok(performance.now() - finishing < 500, "Reading what a command ran took " + Math.round(performance.now() - finishing) + " ms.");
		};

		// A command of the editor's counts what it ran, from its start to its finish, in every realm of its editor,
		// and nothing another editor ran meanwhile; one VS Code has of its own (the palette's) ran the same code, but nothing
		// it ran registers it. A hub request the editor serves is a way in too, under the file that serves it, and a view shown, under the
		// file that registers it.
		await command("command|editor.sample");
		await command("command|workbench.action.quickOpen");
		await command("hub request|sample.request", "sample.request");
		await command("view|sample.view", "sample.view");
		await ways.keep();

		const user = userSlug(fs.readFileSync(`${root}/.git/config`, "utf8"));
		const [envelope] = fs.readFileSync(`${root}/${runsPath(user, "local")}`, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as import("@brianjenkins94/util/silo/evidence").RunEnvelope);
		const reached = parseEvidence(fs.readFileSync(`${root}/${localEvidencePath(user, envelope.environment, FILE)}`, "utf8")).filter((observation) => observation.kind === "reached").map((observation) => [observation.span, observation.by]);

		// It goes in its person's evidence beside the tests, under the file that registers it.
		assert.deepEqual(reached, [
			[
				"code:return \"sampled\";",
				[
					reachKey(FILE, "command|editor.sample")
				]
			],
			[
				"code:return \"served\";",
				[
					reachKey(FILE, "hub request|sample.request")
				]
			],
			[
				"code:return \"shown\";",
				[
					reachKey(FILE, "view|sample.view")
				]
			]
		]);
		assert.equal(envelope.title, "This editor, as used");

		// Nothing new since, nothing kept again.
		await ways.keep();
		assert.equal(fs.readFileSync(`${root}/${runsPath(user, "local")}`, "utf8").split("\n").filter((line) => line !== "").length, 1);
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
	}
}
