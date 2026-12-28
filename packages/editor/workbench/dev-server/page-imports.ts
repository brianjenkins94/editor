import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { pinsOf } from "../../npm/install";

interface Manifest { "main"?: string; "module"?: string; "exports"?: unknown; "dependencies"?: Record<string, string>; "devDependencies"?: Record<string, string>; "peerDependencies"?: Record<string, string> }

// lib's modules of Node's built-ins for a browser, each by its built-in's name (F-141).
const BUILTINS = "@brianjenkins94/util/node/";

// Where a page's server has the packages the editor installed in the workspace's node_modules (npm/install-locally.ts).
const PACKAGES = "/@pkg/";

// (the conditions of a package's exports a page meets)
const CONDITIONS = new Set([
	"browser",
	"import",
	"module",
	"default"
]);

// The nearest file of a name to a folder: in it, or in one above it up to the workspace's, as Node and TypeScript look.
export function nearest(workspace: string, folder: string, name: string): string | undefined {
	if (fs.existsSync(`${folder}/${name}`)) {
		return `${folder}/${name}`;
	}

	return folder.startsWith(workspace + "/")
		? nearest(workspace, folder.slice(0, folder.lastIndexOf("/")), name)
		: undefined;
}

function manifestIn(folder: string): Manifest | undefined {
	try {
		return JSON.parse(fs.readFileSync(`${folder}/package.json`, "utf8")) as Manifest;
	} catch {
		return undefined;
	}
}

// The file an export is, where it's one a page can load.
function targetOf(exported: unknown): string | undefined {
	if (typeof exported === "string") {
		return exported;
	}

	if (typeof exported !== "object" || exported === null) {
		return undefined;
	}

	for (const [condition, each] of Object.entries(exported)) {
		const target = Array.isArray(exported) || CONDITIONS.has(condition)
			? targetOf(each)
			: undefined;

		if (target !== undefined) {
			return target;
		}
	}

	return undefined;
}

// What a pattern's star stands for, for each of the package's files it matches.
function starsOf(folder: string, target: string): string[] {
	const [before, after] = target.split("*");
	const within = before.slice(0, before.lastIndexOf("/") + 1);
	const listed = fs.existsSync(`${folder}/${within}`)
		? fs.readdirSync(`${folder}/${within}`, { "recursive": true }) as string[]
		: [];

	return listed.map((file) => within + file).filter((file) => file.startsWith(before) && file.endsWith(after) && file.length > before.length + after.length).map((file) => file.slice(before.length, file.length - after.length));
}

// Each specifier of an installed package's, with the file it is: its exports, or with none, its main and its files.
function entriesOf(name: string, folder: string, { exports, main, module }: Manifest): [string, string][] {
	if (exports === undefined) {
		return [
			[name, module ?? main ?? "index.js"],
			[`${name}/`, ""]
		].map(([specifier, file]) => [
			specifier,
			file.replace(/^\.\//u, "")
		]);
	}

	const subpaths: [string, unknown][] = typeof exports === "object" && exports !== null && Object.keys(exports).every((key) => key.startsWith("."))
		? Object.entries(exports)
		: [
				[".", exports]
			];

	return subpaths.flatMap(function([subpath, exported]): [string, string][] {
		const target = targetOf(exported)?.replace(/^\.\//u, "");
		const specifier = name + subpath.slice(1);

		if (target === undefined) {
			return [];
		}

		return subpath.includes("*")
			? starsOf(folder, target).map((star) => [
					specifier.replace("*", () => star),
					target.replaceAll("*", () => star)
				])
			: [
					[specifier, target]
				];
	});
}

// A module's address with the others a relative import may ask for it by ("./count" for count.ts, "./lib" for its index): a
// browser runs a module once for each address, so they're all the one.
function aliasesOf(address: string): [string, string][] {
	const bare = address.replace(/\.[cm]?[jt]sx?$/u, "");

	return [
		...new Set([
			bare,
			bare.replace(/\/index$/u, "")
		])
	].filter((each) => each !== address).map((each) => [
		each,
		address
	]);
}

// The package one of a page's server's addresses is in: its folder, and the folder's own address. A linked package's is where the link goes, so its code is the
// workspace's, compiled and counted as the rest is.
export function packageAt(workspace: string, pathname: string): { "folder": string; "address": string } | undefined {
	const [, name] = /^\/@pkg\/((?:@[^/]+\/)?[^/]+)\//u.exec(pathname) ?? [];
	const folder = `${workspace}/node_modules/${name}`;

	return name === undefined || !fs.existsSync(folder)
		? undefined
		: {
				"folder": fs.realpathSync(folder),
				"address": PACKAGES + name
			};
}

// SOURCE: pre-cut's almostnode frameworks/packages.ts
/** A version esm.sh can serve (a semver range or tag) — not a URL, `file:`, `workspace:`, git … */
function isRegistrySpec(spec: string): boolean {
	return !/^[a-z][\d+.a-z-]*:/iu.test(spec) && !spec.includes("/");
}

// SOURCE: pre-cut's almostnode frameworks/packages.ts
/**
 * The esm.sh URL for a registry dependency's `subpath` ("", "/" for an import map's prefix, or "/sub"). One definition
 * for the import map and for rewritten imports, so a module loads once whichever way it's reached: react/react-dom get
 * the `?dev` build the React-Refresh preamble hooks; other deps get `?external=react,react-dom`, so a component library
 * shares the app's single React copy rather than pulling its own.
 *
 * `deps`: the exact versions of what it depends on, all the way down (`name@version,…` — esm.sh's `deps`, which esm.sh
 * hands down to each dependency's own build, as just that dependency's), so none of them is esm.sh's own pick. It's the
 * same list esm.sh hands this package when another imports it, so both ways in are one build. A prefix (its subpaths
 * appended after) can't carry a scoped name — esm.sh reads a `/` there as the path — so a prefix has none of those.
 */
function registryUrl(name: string, version: string, subpath: string, deps: string[] = []): string {
	const query = name === "react" || name === "react-dom"
		? "dev"
		: "external=react,react-dom";
	const pinned = (list: string[]): string => (list.length === 0
		? ""
		: `&deps=${list.join(",")}`);

	if (subpath === "/") {
		return `https://esm.sh/${name}@${version}&${query}${pinned(deps.filter((each) => !each.startsWith("@")))}/`;
	}

	// A file inside the package, rather than one of its entries (`pkg/dist/button.js`): not bundled, so what two of them
	// share is one module, as it is installed (bundled, each has its own copy, and a custom element is defined twice).
	const whole = /\.m?js$/u.test(subpath)
		? "&bundle=false"
		: "";

	return `https://esm.sh/${name}@${version}${subpath}?${query}${whole}${pinned(deps)}`;
}

// SOURCE: pre-cut's almostnode frameworks/packages.ts
/** Each pinned package (name → its version and the names it depends on) → `name`'s dependencies all the way down, each
 *  at its pinned version (registryUrl's `deps`), sorted; none for a package not pinned at `version`. */
function pinnedDependencies(pins: Record<string, { "version": string; "dependencies"?: string[] }>, name: string, version: string): string[] {
	if (pins[name]?.version !== version) {
		return [];
	}

	const seen = new Set<string>([name]);
	const queue = [
		...pins[name].dependencies ?? []
	];

	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		if (!seen.has(next) && pins[next] !== undefined) {
			seen.add(next);
			queue.push(...pins[next].dependencies ?? []);
		}
	}

	seen.delete(name);

	return [...seen].map((each) => `${each}@${pins[each].version}`).toSorted();
}

function registryEntries(pins: ReturnType<typeof pinsOf>, name: string, range: string): [string, string][] {
	const version = pins[name]?.version ?? range;
	const deps = pinnedDependencies(pins, name, version);

	return [
		[
			name,
			registryUrl(name, version, "", deps)
		],
		[
			`${name}/`,
			registryUrl(name, version, "/", deps)
		]
	];
}

// Where a page's bare imports load from: each dependency the nearest package.json to its folder declares, from esm.sh, at the version
// the editor pinned for the workspace (F-48), or the range it declares where none is pinned. One that isn't the registry's
// (a tarball, or a folder's) is the server's to serve, from the workspace's node_modules, and what it depends on is the
// page's too, where the page doesn't declare it. `server` is the server's address, which each of the package's has in front,
// as its modules' own relative imports do: a module reached both ways is one.
export function importsOf(workspace: string, folder: string, server: string): Record<string, string> {
	const manifest = manifestIn(nearest(workspace, folder, "package.json")?.replace(/\/package\.json$/u, "") ?? folder);
	const pins = pinsOf(workspace);
	const declared = new Map(Object.entries({
		...manifest?.devDependencies,
		...manifest?.dependencies
	}));

	const imports: Record<string, string> = {};

	// (a Map's entries, so what's added as it goes is gone through too)
	for (const [name, range] of declared) {
		const installed = `${workspace}/node_modules/${name}`;
		const own = isRegistrySpec(range)
			? undefined
			: manifestIn(installed);

		if (own !== undefined) {
			Object.assign(imports, Object.fromEntries(entriesOf(name, installed, own).flatMap(function([specifier, at]) {
				const address = server.replace(/\/$/u, "") + PACKAGES + name + "/" + at;

				return [
					[
						specifier,
						address
					],
					...aliasesOf(address)
				];
			})));

			for (const [dependency, wanted] of Object.entries({
				...own.peerDependencies,
				...own.dependencies
			}).filter(([each]) => !declared.has(each))) {
				declared.set(dependency, wanted);
			}
		} else if (isRegistrySpec(range)) {
			Object.assign(imports, Object.fromEntries(registryEntries(pins, name, range)));
		}
	}

	return {
		...Object.fromEntries(Object.entries(imports).filter(([specifier]) => specifier.startsWith(BUILTINS)).map(([specifier, address]) => [
			"node:" + specifier.slice(BUILTINS.length),
			address
		])),
		...imports
	};
}

// A package's module with `process` where it reads one and has none, on its first line, so its lines hold.
export function withProcess(code: string): string {
	return /(?<![\w.$])process\s*[.[]/u.test(code) && !/\b(?:function|var|let|const|class|import)\s+process\b/u.test(code)
		? "import process from \"node:process\"; " + code
		: code;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const root = await fs.promises.mkdtemp("/page-imports-");

	async function write(file: string, text: string) {
		await fs.promises.mkdir(`${root}/${file}`.slice(0, `${root}/${file}`.lastIndexOf("/")), { "recursive": true });
		await fs.promises.writeFile(`${root}/${file}`, text);
	}

	try {
		await write("app/package.json", JSON.stringify({
			"dependencies": { "ms": "2.1.3", "parts": "file:../parts", "@scope/tools": "https://tools.example/tools@latest.tgz" }
		}));
		await write("parts/package.json", JSON.stringify({
			"exports": {
				".": { "types": "./src/index.d.ts", "default": "./src/index.ts" },
				"./styles/*": "./src/styles/*.ts",
				"./node": { "node": "./src/node.ts" }
			},
			"dependencies": { "uqr": "0.1.2" },
			"peerDependencies": { "ms": ">=1" }
		}));
		await write("parts/src/styles/admin.ts", "");
		await write("parts/src/styles/deep/table.ts", "");
		await write("node_modules/@scope/tools/package.json", JSON.stringify({ "main": "./main.js" }));
		await write("game/package.json", JSON.stringify({
			"dependencies": { "@brianjenkins94/util": "https://tools.example/util@latest.tgz" }
		}));
		await write("node_modules/@brianjenkins94/util/package.json", JSON.stringify({ "exports": { "./env": "./env.js", "./node/path": "./node/path.js" } }));
		await fs.promises.symlink(`${root}/parts`, `${root}/node_modules/parts`);

		const imports = importsOf(root, `${root}/app`, "/__virtual__/tab/5173/");

		// The registry's from esm.sh, at what the page declares, whatever a package it uses asks for; and what only that
		// package depends on.
		assert.equal(imports["ms"], registryUrl("ms", "2.1.3", ""));
		assert.equal(imports["uqr"], registryUrl("uqr", "0.1.2", ""));

		// A page in a folder below its package's has the package's.
		await write("app/pages/index.html", "");
		assert.deepEqual(importsOf(root, `${root}/app/pages`, "/__virtual__/tab/5173/"), imports);
		assert.deepEqual(importsOf(root, `${root}/none`, "/__virtual__/tab/5173/"), {});

		// A folder's and a tarball's from the page's server, each by its exports: a pattern's for each file it matches, and
		// none for what a page can't load.
		assert.deepEqual(Object.fromEntries(Object.entries(imports).filter(([specifier, address]) => address.startsWith("/") && !specifier.startsWith("/"))), {
			"parts": "/__virtual__/tab/5173/@pkg/parts/src/index.ts",
			"parts/styles/admin": "/__virtual__/tab/5173/@pkg/parts/src/styles/admin.ts",
			"parts/styles/deep/table": "/__virtual__/tab/5173/@pkg/parts/src/styles/deep/table.ts",
			"@scope/tools": "/__virtual__/tab/5173/@pkg/@scope/tools/main.js",
			"@scope/tools/": "/__virtual__/tab/5173/@pkg/@scope/tools/"
		});

		// One address, however a package's own modules ask for it.
		assert.equal(imports["/__virtual__/tab/5173/@pkg/parts/src/styles/admin"], imports["parts/styles/admin"]);
		assert.equal(imports["/__virtual__/tab/5173/@pkg/parts/src/index"], imports["parts"]);
		assert.equal(imports["/__virtual__/tab/5173/@pkg/parts/src"], imports["parts"]);

		// Node's built-ins, where the page has lib's modules of them, and none where it doesn't.
		assert.equal(importsOf(root, `${root}/game`, "/")["node:path"], "/@pkg/@brianjenkins94/util/node/path.js");
		assert.equal(imports["node:path"], undefined);

		// `process` for a module that reads one, not for one that has its own, or asks whether there is one.
		assert.equal(withProcess("var isWindows = process.platform === \"win32\";"), "import process from \"node:process\"; var isWindows = process.platform === \"win32\";");
		assert.equal(withProcess("var process = { \"env\": {} };\nprocess.env;"), "var process = { \"env\": {} };\nprocess.env;");
		assert.equal(withProcess("globalThis.process?.argv;"), "globalThis.process?.argv;");

		// Which are the linked folder's files, and the tarball's.
		assert.deepEqual(packageAt(root, "/@pkg/parts/src/index.ts"), { "folder": `${root}/parts`, "address": "/@pkg/parts" });
		assert.deepEqual(packageAt(root, "/@pkg/@scope/tools/main.js"), { "folder": `${root}/node_modules/@scope/tools`, "address": "/@pkg/@scope/tools" });
		assert.equal(packageAt(root, "/src/main.ts"), undefined);
	} finally {
		await fs.promises.rm(root, { "recursive": true });
	}
}
