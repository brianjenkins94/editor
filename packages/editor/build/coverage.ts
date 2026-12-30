import type { Plugin } from "vite";
import * as path from "node:path";
import { setTimeout } from "node:timers/promises";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { withoutInlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";
import { instrument } from "almostnode/instrument";
import ts from "typescript";
import { blobOid } from "../shared/blob-oid";
import { preludeOf, scriptOf } from "../shared/evidence-runtime";

const REPO = path.resolve(url.fileURLToPath(new URL("../../../", import.meta.url))).split(path.sep).join("/");

function ours(id: string): string | undefined {
	const [file, query] = id.split("?");

	// (a module's text, `?script`, is a string, not code that runs)
	if (query === "script") {
		return undefined;
	}

	if (!file.startsWith(REPO + "/") || !/\.(m?[jt]sx?)$/u.test(file)) {
		return undefined;
	}

	const relative = file.slice(REPO.length + 1);
	const linked = /^.*node_modules\/(?:@brianjenkins94\/)?((?:account|almostnode|bablr-language-ts|editor-api|hub|observability|playwright|theme|tsval)\/.*)$/u.exec(relative);

	if ((relative.includes("node_modules/") && linked === null) || /\/(?:dist|test|fixtures)\//u.test(relative) || /\.test\.[mc]?[jt]sx?$/u.test(relative) || relative.endsWith("almostnode/frameworks/instrument.ts") || /^packages\/editor\/shared\/(?:cookie-paths|page-tap|sampler|socket-gate)\.ts$/u.test(relative)) {
		return undefined;
	}

	return linked === null
		? relative
		: "packages/" + linked[1];
}

// A module of the editor's, counting what it runs, and its source map back to its own lines.
export async function counted(code: string, id: string): Promise<{ "code": string; "map": string } | undefined> {
	const name = ours(id);

	if (name === undefined) {
		return undefined;
	}

	// (its version is the file's own, but its inline tests aren't counted: they never run here)
	const version = await blobOid(code);
	const sites = instrument();
	const { diagnostics, outputText, sourceMapText } = ts.transpileModule(withoutInlineTests(code, id), {
		"fileName": name,
		"reportDiagnostics": true,
		"compilerOptions": {
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"jsx": ts.JsxEmit.Preserve,
			"allowJs": true,
			"verbatimModuleSyntax": false,
			"useDefineForClassFields": true,
			"sourceMap": true,
			"inlineSources": true
		},
		"transformers": {
			"before": [sites.before]
		}
	});

	// (TypeScript makes something of code that doesn't parse, which builds and isn't what was written: left as it is, the
	// bundler says where it's wrong)
	if (diagnostics.length > 0) {
		return undefined;
	}

	const map = JSON.parse(sourceMapText) as { "mappings": string };
	const prelude = preludeOf(name, version, sites.sites());

	// (the prelude's lines are in front, so the map moves down as many)
	return {
		"code": `${prelude}\n${outputText.replace(/\n\/\/# sourceMappingURL=.*$/u, "")}`,
		"map": JSON.stringify({
			...map,
			"sources": [id.split("?")[0]],
			"mappings": ";".repeat(prelude.split("\n").length) + map.mappings
		})
	};
}

export async function instrumented(code: string, id: string): Promise<string | undefined> {
	return (await counted(code, id))?.code;
}

// A module's JavaScript as text (`?script`), for a realm that runs it from a string: shared/evidence-runtime.ts's realm.
export function scriptText(): Plugin {
	return {
		"name": "script-text",
		"enforce": "pre",
		"load": function(id) {
			const [file, query] = id.split("?");

			return query === "script"
				? `export default ${JSON.stringify(scriptOf(ts, fs.readFileSync(file)))};`
				: undefined;
		}
	};
}

// Each module's counted code until its text changes: a build of the workbench reads one for each worker and extension that
// has it, and a build after an edit reads them all again, which took over half of it in the editor (F-133). It's kept on
// disk too, one file for each module, for the first build of a dev server started again.
const last = new Map<string, { "code": string; "made": ReturnType<typeof counted> }>();

const KEPT = url.fileURLToPath(new URL("../node_modules/.vite/counted/", import.meta.url));

// How a module is counted: a change to any of it counts them all again.
const COUNTERS = ["./coverage.ts", "../shared/evidence-runtime.ts", "../../almostnode/frameworks/instrument.ts"].map((file) => url.fileURLToPath(new URL(file, import.meta.url)));
let counters: Promise<string> | undefined;

async function countedKept(code: string, id: string, folder: string): ReturnType<typeof counted> {
	const [module] = id.split("?");
	const file = path.join(folder, `${ours(id).replaceAll("/", "+")}.json`);

	counters ??= blobOid([ts.version, ...COUNTERS.map((each) => fs.readFileSync(each))].join("\n"));

	// (its inline tests are left out by a package's code, whose version floats: what's left is asked for, not that version)
	const by = await blobOid(JSON.stringify([await counters, module, code, withoutInlineTests(code, id)]));

	try {
		const kept = JSON.parse(fs.readFileSync(file)) as { "by": string; "code": string; "map": string };

		if (kept.by === by) {
			return { "code": kept.code, "map": kept.map };
		}
	} catch {
	}

	const made = await counted(code, id);

	if (made !== undefined) {
		fs.mkdirSync(folder, { "recursive": true });
		fs.writeFileSync(file, JSON.stringify({ "by": by, ...made }));
	}

	return made;
}

async function countedOnce(code: string, id: string, folder: string): ReturnType<typeof counted> {
	if (ours(id) === undefined) {
		return undefined;
	}

	const [file] = id.split("?");

	if (last.get(file)?.code !== code) {
		last.set(file, { "code": code, "made": countedKept(code, id, folder) });
	}

	return last.get(file).made;
}

// Counts what a build will read before there is one, a file at a time, so what else this process does goes on between.
export async function countAhead(files: string[], folder = KEPT): Promise<void> {
	if (process.env["COVERAGE"] === "0") {
		return;
	}

	for (const file of files) {
		// (one that's gone, or that can't be counted, is the build's to say)
		try {
			await countedOnce(fs.readFileSync(file), file.split(path.sep).join("/"), folder);
		} catch {
		}

		await setTimeout(50);
	}
}

export function coverage(folder = KEPT): Plugin[] {
	if (process.env["COVERAGE"] === "0") {
		return [];
	}

	return [
		{
			"name": "coverage",
			"enforce": "pre",
			"transform": async (code, id) => countedOnce(code, id, folder)
		}
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { runInNewContext } = await import("node:vm");
	const { askRealms, linesRan, watchRealms } = await import("../shared/coverage");

	const FILE = "packages/editor/workbench/sample.ts";
	// (line 2, `return "nobody"`, is never reached; a declaration, line 0, isn't a statement that runs)
	const SOURCE = "export function greet(name: string | null) {\n\tif (name === null) {\n\t\treturn \"nobody\";\n\t}\n\n\treturn \"hello \" + name;\n}\n\nglobalThis.said = [greet(\"ann\"), greet(\"bo\")];\n";
	const code = await instrumented(SOURCE, `${REPO}/${FILE}`);

	assert.notEqual(code, undefined);

	// A module's inline tests aren't counted, and don't come along: what only they import isn't loaded.
	{
		const tested = SOURCE + "\nif (isEntry(import.meta)) {\n\tawait import(\"../test/vscode-stand-in\");\n}\n";

		assert.equal((await instrumented(tested, `${REPO}/${FILE}`)).includes("stand-in"), false);
	}

	// Its source map points at its own lines, past the prelude in front.
	{
		const { SourceMap } = await import("node:module");
		const mapped = (await counted(SOURCE, `${REPO}/${FILE}`));
		const lines = mapped.code.split("\n");
		const line = lines.findIndex((each) => each.includes("\"hello \""));
		const entry = new SourceMap(JSON.parse(mapped.map)).findEntry(line, lines[line].indexOf("return"));

		assert.equal("originalLine" in entry && entry.originalLine, 5);
	}

	// A module of the editor's counts what it runs in every realm it runs in: two, here. Each says hello as it starts.
	const started = watchRealms();
	const realms = [1, 2].map(function() {
		const context: Record<string, unknown> = { "BroadcastChannel": BroadcastChannel, "setTimeout": setTimeout, "clearTimeout": clearTimeout };

		context["globalThis"] = context;
		runInNewContext(code.replace(/^export /mu, ""), context);

		return context as { "said": string[]; "__evidence": { "ran": () => Record<string, [number, number][]>; "versions": (ran: Record<string, [number, number][]>) => Record<string, string>; "quiet": () => void } };
	});

	assert.deepEqual(realms.map((realm) => [...realm.said]), [
		["hello ann", "hello bo"],
		["hello ann", "hello bo"]
	]);

	// Each answers on the coverage channel what it ran, at its version: the source's git blob id.
	const named = await askRealms({ "ask": "realms" });

	assert.equal(named.length, 2);
	assert.deepEqual(started.realms().toSorted(), named.map((answer) => answer.realm).toSorted());
	started.stop();

	// A question to realms by name ends as soon as they've all answered.
	const asked = performance.now();
	const answers = await askRealms({
		"ask": "ran",
		"realms": named.map((answer) => answer.realm)
	});

	assert.ok(performance.now() - asked < 1000);
	assert.equal(answers.length, 2);
	assert.deepEqual(linesRan(answers), {
		[FILE]: [1, 5, 8]
	});
	assert.deepEqual(answers.map((answer) => answer.versions), [
		{ [FILE]: await blobOid(SOURCE) },
		{ [FILE]: await blobOid(SOURCE) }
	]);

	// A worker started for one run asks nothing: it reads what its realm ran from the runtime itself.
	const [first] = realms;
	const ran = first.__evidence.ran();

	assert.deepEqual(linesRan([
		{ "realm": "", "ran": ran }
	]), {
		[FILE]: [1, 5, 8]
	});
	assert.deepEqual({
		...first.__evidence.versions(ran)
	}, { [FILE]: await blobOid(SOURCE) });

	// Nor is it asked: it says nothing on the channel, so another run can't take what it ran as theirs.
	first.__evidence.quiet();
	assert.equal((await askRealms({ "ask": "realms" })).length, 1);

	// A linked package's module counts as its package's; code that isn't the editor's, a test, and the instrumenter don't.
	assert.ok((await instrumented(SOURCE, `${REPO}/packages/editor/node_modules/@brianjenkins94/tsval/src/sample.ts`))?.includes(JSON.stringify("packages/tsval/src/sample.ts")));
	assert.deepEqual(await Promise.all([
		`/elsewhere/${FILE}`,
		`${REPO}/packages/editor/test/sample.ts`,
		`${REPO}/packages/almostnode/frameworks/instrument.ts`,
		`${REPO}/node_modules/ms/index.js`
	].map(async (id) => instrumented(SOURCE, id))), [
		undefined,
		undefined,
		undefined,
		undefined
	]);

	const folder = await fs.mkdtemp(path.join((await import("node:os")).tmpdir(), "counted-"));

	try {
		// One build after another has a module as it is now: the same again while it's unchanged, and the edit's once it isn't.
		const transform = coverage(folder)[0].transform as (code: string, id: string) => ReturnType<typeof counted>;
		const built = await transform(SOURCE, `${REPO}/${FILE}`);

		assert.equal(await transform(SOURCE, `${REPO}/${FILE}?worker`), built);
		assert.ok((await transform(SOURCE.replace("hello", "goodbye"), `${REPO}/${FILE}`)).code.includes("goodbye"));

		// Code that doesn't parse stays as it's written.
		assert.equal(await transform("export function activate((context: string): void {}\n", `${REPO}/${FILE}`), undefined);

		// What's counted before there's a build is kept for it, past a file that's gone.
		await countAhead(["gone.ts", "packages/editor/shared/blob-oid.ts"].map((name) => path.join(REPO, name)), folder);
		assert.ok(fs.readdirSync(folder).includes("packages+editor+shared+blob-oid.ts.json"));

		// A dev server started again takes what the last one kept, until the module changes.
		assert.deepEqual(await countedKept(SOURCE, `${REPO}/${FILE}`, folder), built);

		const file = path.join(folder, `${FILE.replaceAll("/", "+")}.json`);

		fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)) as object, "code": "kept" }));
		assert.equal((await countedKept(SOURCE, `${REPO}/${FILE}`, folder)).code, "kept");
		assert.ok((await countedKept(SOURCE.replace("hello", "goodbye"), `${REPO}/${FILE}`, folder)).code.includes("goodbye"));
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}

	// COVERAGE=0 builds without the counters.
	process.env["COVERAGE"] = "0";
	assert.deepEqual(coverage(), []);
	delete process.env["COVERAGE"];
	assert.equal(coverage().length, 1);
}
