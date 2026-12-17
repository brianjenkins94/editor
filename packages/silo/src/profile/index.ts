import type { Logger } from "@brianjenkins94/util/logger";
import type { Sampled } from "./preload";
import * as path from "node:path";
import { isCI, isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { environmentKey } from "@brianjenkins94/util/silo/evidence";
import { localTimesDir } from "@brianjenkins94/util/silo/layout";
import { foldTimed, parseTimed, timedText } from "@brianjenkins94/util/silo/reduce";
import { gitUser, nodeEnvironment } from "@brianjenkins94/util/silo/runs";
import { PRELOAD } from "./preload";

// Each function of a file's, by the names it's in (check.reached): a name stays through an edit, which an offset doesn't. A
// callback with no name is its function's, and what runs as the module loads is the module's.
async function functionsOf(file: string, text: string): Promise<(line: number, column: number) => string> {
	const { "default": ts } = await import("typescript");
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

	function nameOf(node: import("typescript").Node): string | undefined {
		if (ts.isClassLike(node) || ts.isFunctionLike(node)) {
			const { parent } = node;
			const name = ts.isConstructorDeclaration(node)
				? undefined
				: node.name ?? (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
					? parent.name
					: undefined);

			return ts.isConstructorDeclaration(node)
				? "constructor"
				: name?.getText(source);
		}

		return undefined;
	}

	return function(line, column) {
		const lines = source.getLineStarts();
		const at = Math.min((lines[line] ?? 0) + column, text.length);
		const names: string[] = [];

		(function visit(node: import("typescript").Node): void {
			const name = nameOf(node);

			if (name !== undefined) {
				names.push(name);
			}

			ts.forEachChild(node, function(child) {
				if (child.pos <= at && at < child.end) {
					visit(child);

					return true;
				}

				return false;
			});
		})(source);

		return names.length === 0
			? "(module)"
			: names.join(".");
	};
}

// What `run` starts with the environment it's given, profiled in Node, and each function's time kept with its program's last
// readings (.silo/local/times), for a commit to share as statistics (D-50). Where there's no profiler, as in the editor, it
// only runs.
async function profile<T>(files: string[], root: string, run: (env: NodeJS.ProcessEnv) => T, parent: Logger): Promise<T> {
	using span = parent.span("silo.profile.run", { "files": files.length });

	const inspects = await import("node:inspector").then(({ Session }) => typeof new Session().connect === "function", () => false);

	if (!inspects) {
		return run(process.env);
	}

	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-profile-"));

	try {
		await fs.writeFile(path.join(folder, "entries.json"), JSON.stringify(files.map((file) => path.resolve(file))));

		const functions = new Map<string, ReturnType<typeof functionsOf>>();
		const result = run({
			...process.env,
			"NODE_OPTIONS": [process.env["NODE_OPTIONS"] ?? "", "--import=" + PRELOAD].join(" ").trim(),
			"SILO_PROFILE": folder
		});

		for (const name of fs.readdirSync(folder).filter((each) => each !== "entries.json")) {
			const { entry, sampled }: { "entry": string; "sampled": Sampled[] } = JSON.parse(fs.readFileSync(path.join(folder, name)));

			await keepTimes(entry, sampled, root, functions);
		}

		span.end({ "profiles": fs.readdirSync(folder).length - 1 });

		return result;
	} finally {
		await fs.rm(folder, { "force": true, "recursive": true });
	}
}

async function keepTimes(entry: string, sampled: Sampled[], root: string, functions: Map<string, ReturnType<typeof functionsOf>>): Promise<void> {
	const from = (file: string) => path.relative(root, file).split(path.sep).join("/");
	const now: Parameters<typeof foldTimed>[1] = [];

	for (const [file, its] of Map.groupBy(sampled.filter((each) => !from(each.file).startsWith("../") && !path.isAbsolute(from(each.file)) && fs.existsSync(each.file)), (each) => each.file)) {
		functions.set(file, functions.get(file) ?? functionsOf(file, fs.readFileSync(file)));

		const functionAt = await functions.get(file);

		now.push(...its.map(({ line, column, ms }) => ({
			"file": from(file),
			"function": functionAt(line, column),
			"ms": ms
		})));
	}

	const kept = path.join(root, localTimesDir(gitUser(root) ?? "local"), environmentKey(nodeEnvironment()), from(entry) + ".jsonl");

	await fs.mkdir(path.dirname(kept), { "recursive": true });
	await fs.writeFile(kept, timedText(foldTimed(fs.existsSync(kept)
		? parseTimed(fs.readFileSync(kept))
		: [], now)));
}

// (CI only runs it: nobody shares its runs)
export async function profiled<T>(files: string[], root: string, run: (env: NodeJS.ProcessEnv) => T, parent: Logger = log): Promise<T> {
	return isCI
		? run(process.env)
		: profile(files, root, run, parent);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { spawnSync } = await import("node:child_process");
	const { withRepo } = await import("@brianjenkins94/backlog/repo");

	// Where the time went, by the names of the functions it was spent in, through their callbacks and an edit above them; not in
	// what the program starts, nor in what isn't the repository's.
	const work = "for (const until = performance.now() + 30; performance.now() < until;) { JSON.stringify({}); }";
	const source = `enum Compiled { Away }\n\nclass Tabs {\n\topen() {\n\t\t[Compiled.Away].forEach(function() {\n\t\t\t${work}\n\t\t});\n\t}\n}\n\nconst close = () => {\n\t${work}\n};\n\nnew Tabs().open();\nclose();\n`;

	await withRepo({
		"src/tabs.ts": source,
		"src/starts.mjs": "import { spawnSync } from \"node:child_process\";\n\nspawnSync(process.execPath, [\"src/other.mjs\"]);\n",
		"src/other.mjs": work
	}, async function(repo) {
		const tsx = import.meta.resolve("tsx");
		const files = ["src/tabs.ts", "src/starts.mjs"].map((file) => path.join(repo, file));
		const times = async (file: string) => {
			const [found] = await Array.fromAsync(fs.glob(`.silo/local/times/*/*/${file}.jsonl`, { "cwd": repo }));

			return found === undefined
				? []
				: parseTimed(fs.readFileSync(path.join(repo, found))).filter((each) => Math.max(...each.readings) > 15);
		};

		const runAll = async () => profile(files, repo, (env) => files.map((file) => spawnSync(process.execPath, ["--import", tsx, file], { "cwd": repo, "env": env }).status), log);

		assert.deepEqual(await runAll(), [0, 0]);
		await fs.writeFile(files[0], "// Tabs.\n\n" + source);
		await runAll();
		assert.deepEqual((await times("src/tabs.ts")).map((each) => [each.file, each.function, each.readings.length]), [
			["src/tabs.ts", "close", 2],
			["src/tabs.ts", "Tabs.open", 2]
		]);
		assert.deepEqual((await times("src/starts.mjs")).filter((each) => each.file === "src/other.mjs"), []);
	});
}
