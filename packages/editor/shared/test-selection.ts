import { isEntry } from "@brianjenkins94/util/env";
import { candidates, packageOf } from "@brianjenkins94/util/silo/graph";

export const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;

export const CONFIG = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|\.npmrc|tsconfig[^/]*\.json)$|^\.silo\/policy\.json$/u;

export interface Change { "path": string; "lines"?: [number, number][] }

export type Why = "test" | "lines run" | "lines not run" | "not run" | "config" | "not code";

export type By = "importers" | "naming" | "package" | "every test";

export interface Selection { "path": string; "why": Why; "tests": number; "by"?: By }

// What Node's `--test` runs where it's given no files.
export function isNodeTestFile(path: string): boolean {
	const parts = path.split("/");
	const name = parts.at(-1) ?? "";

	if (!/\.[cm]?[jt]s$/u.test(name) || parts.some((part) => part === "node_modules" || part.startsWith("."))) {
		return false;
	}

	return /^test\.|^test-|[.\-_]test\.[cm]?[jt]s$/u.test(name) || parts.slice(0, -1).includes("test");
}

// Those, and Playwright's specs wherever they are.
export function isTestFile(path: string): boolean {
	return isNodeTestFile(path) || (/\.spec\.[cm]?[jt]s$/u.test(path) && !path.includes("node_modules/"));
}

export interface Statics {
	"importers": ReadonlyMap<string, ReadonlySet<string>>;
	"packages": readonly string[];
	"tests": ReadonlyMap<string, string>;
}

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bnew\s+URL\s*\(\s*)["']([^"'\n]+)["']/gu;

export function staticsOf(code: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>, isTest: (path: string) => boolean): Statics {
	const packages = [...manifests].flatMap(([manifest, text]) => {
		const found = packageOf(manifest, text);

		return found === undefined
			? []
			: [found];
	});
	const byName = new Map(packages.map((each) => [each.name, each]));
	const resolve = (from: string, specifier: string): string | undefined => {
		if (specifier.startsWith(".")) {
			return candidates(from, specifier).find((each) => code.has(each));
		}

		const name = specifier.startsWith("@")
			? specifier.split("/").slice(0, 2).join("/")
			: specifier.split("/")[0];
		const found = byName.get(name);

		if (found === undefined) {
			return undefined;
		}

		const subpath = "." + specifier.slice(name.length);
		const entry = found.exports[subpath] ?? `./${subpath.slice(2)}`;

		return candidates(`${found.dir}/package.json`, entry.startsWith(".")
			? entry
			: `./${entry}`).find((each) => code.has(each));
	};

	const importers = new Map<string, Set<string>>();

	for (const [file, text] of code) {
		for (const [, specifier] of text.matchAll(SPECIFIER)) {
			const target = resolve(file, specifier);

			if (target !== undefined && target !== file) {
				importers.set(target, (importers.get(target) ?? new Set()).add(file));
			}
		}
	}

	return {
		"importers": importers,
		"packages": [
			...manifests.keys()
		].map((manifest) => manifest.slice(0, Math.max(0, manifest.lastIndexOf("/")))).filter((dir) => dir !== ""),
		"tests": new Map([...code].filter(([file]) => isTest(file)))
	};
}

function packageDirOf(path: string, packages: readonly string[]): string | undefined {
	return packages.filter((dir) => path.startsWith(`${dir}/`)).sort((one, other) => other.length - one.length)[0];
}

function fallbackOf(path: string, reach: Record<string, Record<string, [number, number][]>>, isTest: (path: string) => boolean, statics: Statics): [By, string[]] {
	if (CONFIG.test(path) && packageDirOf(path, statics.packages) === undefined) {
		return [
			"every test",
			Object.keys(reach)
		];
	}

	const ranFile = (file: string): string[] => Object.entries(reach).filter(([id, files]) => Object.hasOwn(files, file) || id.split(" › ")[0] === file).map(([id]) => id);

	if (!CONFIG.test(path)) {
		const found = new Set<string>();
		const seen = new Set([path]);
		const queue = [path];

		while (queue.length > 0) {
			for (const importer of statics.importers.get(queue.shift() ?? "") ?? []) {
				if (!seen.has(importer)) {
					seen.add(importer);

					const ran = ranFile(importer);

					if (ran.length > 0 || isTest(importer)) {
						for (const id of ran) {
							found.add(id);
						}
					} else {
						queue.push(importer);
					}
				}
			}
		}

		if (found.size > 0) {
			return [
				"importers",
				[...found]
			];
		}

		const quoted = (text: string, name: string): boolean => text.includes(`"${name}"`) || text.includes(`'${name}'`);
		const names = (test: string, text: string, file: string): boolean => quoted(text, file.split("/").slice(-2).join("/")) || (packageDirOf(test, statics.packages) === packageDirOf(file, statics.packages) && quoted(text, file.split("/").at(-1) ?? file));
		const naming = [...statics.tests].filter(([test, text]) => [...seen].some((file) => names(test, text, file))).flatMap(([test]) => ranFile(test));

		if (naming.length > 0) {
			return ["naming", naming];
		}
	}

	for (let dir = packageDirOf(path, statics.packages); dir !== undefined; dir = packageDirOf(dir, statics.packages)) {
		const inside = Object.entries(reach).filter(([id, files]) => id.startsWith(`${dir}/`) || Object.keys(files).some((file) => file.startsWith(`${dir}/`))).map(([id]) => id);

		if (inside.length > 0) {
			return ["package", inside];
		}
	}

	return ["package", []];
}

export function selectionOf(changes: Change[], reach: Record<string, Record<string, [number, number][]>>, isTest: (path: string) => boolean, statics?: Statics): { "tests": Map<string, string[]>; "why": Selection[] } {
	const tests = new Map<string, string[]>();
	const select = (ids: Iterable<string>, path: string): void => {
		for (const id of ids) {
			tests.set(id, [
				...tests.get(id) ?? [],
				path
			]);
		}
	};

	const fallback = (path: string, why: Why): Selection => {
		if (statics === undefined) {
			return { "path": path, "why": why, "tests": 0 };
		}

		const [by, ids] = fallbackOf(path, reach, isTest, statics);

		select(ids, path);

		return {
			"path": path,
			"why": why,
			"tests": ids.length,
			"by": by
		};
	};

	const why = changes.map(({ path, lines }): Selection => {
		if (isTest(path)) {
			const own = Object.keys(reach).filter((id) => id.split(" › ")[0] === path);

			select(own, path);

			return { "path": path, "why": "test", "tests": own.length };
		}

		if (CONFIG.test(path)) {
			return fallback(path, "config");
		}

		if (!CODE.test(path)) {
			return { "path": path, "why": "not code", "tests": 0 };
		}

		const ranIt = Object.entries(reach).filter(([, files]) => Object.hasOwn(files, path));

		if (ranIt.length === 0) {
			return fallback(path, "not run");
		}

		const ranLines = ranIt.filter(([, files]) => lines === undefined || files[path].some(([from, to]) => lines.some(([first, last]) => first <= to && from <= last)));

		select(ranLines.map(([id]) => id), path);

		return {
			"path": path,
			"why": ranLines.length === 0
				? "lines not run"
				: "lines run",
			"tests": ranLines.length
		};
	});

	return { "tests": tests, "why": why };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// Two tests of src/math.test.ts: one ran src/math.ts's lines 0 to 2, the other its lines 4 to 6.
	const reach = {
		"src/math.test.ts › adds": {
			"src/math.ts": [
				[0, 2]
			] as [number, number][]
		},
		"src/math.test.ts › takes away": {
			"src/math.ts": [
				[4, 6]
			] as [number, number][]
		}
	};

	const { tests, why } = selectionOf([
		{
			"path": "src/math.ts",
			"lines": [
				[5, 5]
			]
		},
		{ "path": "README.md" }
	], reach, isTestFile);

	assert.deepEqual([
		...tests.keys()
	], ["src/math.test.ts › takes away"]);
	assert.deepEqual(why, [
		{ "path": "src/math.ts", "why": "lines run", "tests": 1 },
		{ "path": "README.md", "why": "not code", "tests": 0 }
	]);

	assert.deepEqual(selectionOf([
		{
			"path": "src/math.ts",
			"lines": [
				[3, 3]
			]
		}
	], reach, isTestFile).why, [
		{ "path": "src/math.ts", "why": "lines not run", "tests": 0 }
	]);
	assert.deepEqual([
		...selectionOf([
			{ "path": "src/math.test.ts" }
		], reach, isTestFile).tests.keys()
	], ["src/math.test.ts › adds", "src/math.test.ts › takes away"]);

	// A file no test ran, imported by one they did: the tests that ran its importer.
	const statics = staticsOf(new Map([
		["src/math.ts", "import { round } from \"./round\";\n"],
		["src/round.ts", "export const round = Math.round;\n"],
		["src/math.test.ts", "import { add } from \"./math\";\n"]
	]), new Map(), isTestFile);
	const imported = selectionOf([
		{
			"path": "src/round.ts",
			"lines": [
				[0, 0]
			]
		}
	], reach, isTestFile, statics);

	assert.deepEqual(imported.why, [
		{
			"path": "src/round.ts",
			"why": "not run",
			"tests": 2,
			"by": "importers"
		}
	]);
}
