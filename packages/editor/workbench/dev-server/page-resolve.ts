import type { Answered, Asked } from "./page-plugins";
import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { importsOf, nearest } from "./page-imports";

const BARE = /^(?![./]|[a-z][\d+.a-z-]*:\/\/|data:|blob:)/iu;

// A module of the server's own, by the import it's for: a package's stylesheet, or what a plugin makes.
const STYLES = "@css/";
const MADE = "@id/";

// The runtime a page's JSX compiles to calls of: the nearest tsconfig.json's to its folder, whichever package a module of it is from.
export async function jsxSourceOf(workspace: string, folder: string): Promise<string> {
	const { "default": ts } = await import("typescript");
	const config = nearest(workspace, folder, "tsconfig.json");

	if (config === undefined) {
		return "react";
	}

	const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
		"useCaseSensitiveFileNames": true,
		"fileExists": (file) => fs.existsSync(file),
		"readFile": (file) => (fs.existsSync(file)
			? fs.readFileSync(file, "utf8")
			: undefined),
		"readDirectory": () => [],
		"getCurrentDirectory": () => folder,
		"onUnRecoverableConfigFileDiagnostic": () => { /* what it has says nothing of JSX */ }
	});

	return parsed?.options.jsxImportSource ?? "react";
}

function addressIn(imports: Record<string, string>, specifier: string): string | undefined {
	const prefix = Object.keys(imports).filter((key) => key.endsWith("/") && specifier.startsWith(key)).toSorted((one, other) => other.length - one.length)[0];

	return imports[specifier] ?? (prefix === undefined
		? undefined
		: imports[prefix] + specifier.slice(prefix.length));
}

// A file inside a package, rather than one of its entries (`pkg/dist/button.js`), as esm.sh serves it unbundled, as
// page-imports.ts's registryUrl says: the import map's prefix for the package can't ask for that, so it's asked here.
function fileAt(imports: Record<string, string>, specifier: string): string | undefined {
	const [, name, file] = /^((?:@[^/]+\/)?[^/]+)(\/.+\.m?js)$/u.exec(specifier) ?? [];
	const entry = imports[name];

	return entry?.startsWith("https://esm.sh/") === true && imports[specifier] === undefined
		? entry.replace("?", () => `${file}?`) + "&bundle=false"
		: undefined;
}

// A stylesheet a page's module imports from a package, as a module: linked, where the package's is, so what it imports
// itself is found from there.
function stylesheet(address: string): string {
	return `const link = document.createElement("link");
link.rel = "stylesheet";
link.crossOrigin = "anonymous";
link.href = new URL(${JSON.stringify(address)}, location.href).href;
await new Promise((resolve, reject) => {
	link.onload = resolve;
	link.onerror = () => { reject(new Error("Unable to load " + link.href + ".")); };
	document.head.append(link);
});
`;
}

// (what a relative import leaves out: TypeScript's have no extension, or a folder for its index)
const ENDINGS = ["", ...[".tsx", ".ts", ".jsx", ".js", ".mjs", ".json"].flatMap((extension) => [extension, "/index" + extension])];

// Where a relative import leads, as its file is named.
function pathFrom(importer: string, specifier: string): string {
	const { pathname } = new URL(specifier, `file://${importer}`);

	try {
		return decodeURIComponent(pathname);
	} catch {
		return pathname;
	}
}

// A relative import by its file's whole name, or by its address where the browser would look for it somewhere else, as from
// the served folder to one beside it: a module has one address however it's asked for, since a browser runs one once for each.
function wholeName(specifier: string, importer: string, address: string, addressOf: (file: string) => string | undefined): string | undefined {
	const at = pathFrom(importer, specifier);
	const ending = ENDINGS.find((each) => fs.existsSync(at + each) && fs.statSync(at + each).isFile());

	if (ending === undefined) {
		return undefined;
	}

	const placed = addressOf(at + ending);

	if (placed !== undefined && placed !== pathFrom(addressOf(importer), specifier + ending)) {
		return address + placed.slice(1);
	}

	return ending === ""
		? undefined
		: specifier + ending;
}

// Where a module's imports are, written in it as Vite does, since a worker has no import map: a package's where the page's
// import map has it, so it's one module either way, and what the map can't say, a package the importing file's own
// package.json has and the page's hasn't, a file inside a package, a package's stylesheet, which a browser takes only as a
// module, and what the config's plugins make. The last two have an address of the server's own, which `load` answers with a
// module's code, and its file where it's one's.
export function createPageResolver(workspace: string, address: string, imports: () => Record<string, string>, ask: (asked: Asked) => Promise<Answered>, addressOf: (file: string) => string | undefined) {
	const made = new Map<string, Promise<Answered>>();
	const declared = new Map<string, Record<string, string>>();

	function importsFrom(importer: string): Record<string, string> {
		const manifest = nearest(workspace, importer.slice(0, importer.lastIndexOf("/")), "package.json");

		if (manifest === undefined) {
			return {};
		}

		const found = declared.get(manifest) ?? importsOf(workspace, manifest.slice(0, manifest.lastIndexOf("/")), address);

		declared.set(manifest, found);

		return found;
	}

	return {
		"resolve": async function(specifier: string, importer: string): Promise<string | undefined> {
			if (/^\/(?!\/)/u.test(specifier)) {
				return specifier.startsWith(address)
					? undefined
					: address + specifier.slice(1);
			}

			if (specifier.startsWith(".")) {
				return wholeName(specifier, importer, address, addressOf);
			}

			if (!BARE.test(specifier)) {
				return undefined;
			}

			const from = addressIn(imports(), specifier) === undefined
				? importsFrom(importer)
				: imports();
			const mapped = addressIn(from, specifier);

			if (mapped !== undefined) {
				if (specifier.endsWith(".css")) {
					return address + STYLES + encodeURIComponent(mapped);
				}

				return fileAt(from, specifier) ?? mapped;
			}

			const making = made.get(specifier) ?? ask({ "specifier": specifier, "importer": importer });

			made.set(specifier, making);

			return (await making).code === undefined
				? undefined
				: address + MADE + encodeURIComponent(specifier);
		},
		// (what the package.json files say, read again: the page is loading)
		"forget": function(): void {
			declared.clear();
		},
		"load": async function(pathname: string): Promise<Answered | undefined> {
			if (pathname.startsWith("/" + STYLES)) {
				return { "code": stylesheet(decodeURIComponent(pathname.slice(STYLES.length + 1))) };
			}

			return pathname.startsWith("/" + MADE)
				? made.get(decodeURIComponent(pathname.slice(MADE.length + 1)))
				: undefined;
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const root = await fs.promises.mkdtemp("/page-resolve-");

	try {
		// A page's JSX is the nearest tsconfig.json's, one it extends included, and React's where there's none.
		await fs.promises.mkdir(`${root}/app`);
		await fs.promises.writeFile(`${root}/tsconfig.json`, JSON.stringify({ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "preact" } }));
		await fs.promises.writeFile(`${root}/app/tsconfig.json`, JSON.stringify({ "extends": "../tsconfig.json" }));
		assert.equal(await jsxSourceOf(root, `${root}/app`), "preact");
		assert.equal(await jsxSourceOf(root, `${root}/elsewhere/pages`), "preact");
		assert.equal(await jsxSourceOf(`${root}/elsewhere`, `${root}/elsewhere/pages`), "react");

		await fs.promises.mkdir(`${root}/parts`);
		await fs.promises.writeFile(`${root}/parts/package.json`, JSON.stringify({ "dependencies": { "uqr": "0.1.2" } }));
		await fs.promises.writeFile(`${root}/parts/said.ts`, "");

		const asked: Asked[] = [];
		const resolver = createPageResolver(root, "/at/", () => ({ "ms": "https://esm.sh/ms@2.1.3?dev", "ms/": "https://esm.sh/ms@2.1.3&dev/" }), async function(question) {
			asked.push(question);

			return "specifier" in question && question.specifier === "virtual:said"
				? { "id": "said", "code": "export {};" }
				: {};
		}, (file) => file.slice(root.length));
		const main = `${root}/app/main.ts`;

		// A package is where the import map has it, for a worker, which has none, and its stylesheet is a module the server makes.
		assert.equal(await resolver.resolve("ms", main), "https://esm.sh/ms@2.1.3?dev");
		assert.equal(await resolver.resolve("ms/one", main), "https://esm.sh/ms@2.1.3&dev/one");
		assert.equal(await resolver.resolve("./ms.css", main), undefined);
		assert.equal((await resolver.resolve("ms/all.css", main)).startsWith("/at/@css/"), true);
		assert.match((await resolver.load(await resolver.resolve("ms/all.css", main).then((at) => at.slice("/at".length)))).code, /new URL\("https:\/\/esm\.sh\/ms@2\.1\.3&dev\/all\.css"/u);

		// A file inside a package comes unbundled, so what two of them share is one module.
		assert.equal(await resolver.resolve("ms/dist/one.js", main), "https://esm.sh/ms@2.1.3/dist/one.js?dev&bundle=false");

		// What the page's package.json hasn't is found by the importing file's.
		assert.match(await resolver.resolve("uqr", `${root}/parts/said.ts`), /^https:\/\/esm\.sh\/uqr@0\.1\.2\?/u);
		assert.equal(await resolver.resolve("uqr", main), undefined);

		// A module of the page's has one address, however it's asked for, and it's the server's.
		assert.equal(await resolver.resolve("../parts/said", main), "../parts/said.ts");
		assert.equal(await resolver.resolve("../parts/said.ts", main), undefined);
		assert.equal(await resolver.resolve("/parts/said.ts", main), "/at/parts/said.ts");

		await fs.promises.mkdir(`${root}/two words`);
		await fs.promises.writeFile(`${root}/two words/said it.ts`, "");
		assert.equal(await resolver.resolve("./said it", `${root}/two words/main.ts`), "./said it.ts");
		assert.equal(await resolver.resolve("./said it.ts", `${root}/two words/main.ts`), undefined);

		// So has one outside the served folder, and one of the folder's asked for from there.
		const inApp = createPageResolver(root, "/at/", () => ({}), async () => ({}), (file) => (file.startsWith(`${root}/app/`)
			? file.slice(`${root}/app`.length)
			: "/@fs" + file));

		await fs.promises.writeFile(main, "");
		assert.equal(await inApp.resolve("../parts/said", main), `/at/@fs${root}/parts/said.ts`);
		assert.equal(await inApp.resolve("../app/main", `${root}/parts/said.ts`), "/at/main.ts");
		assert.equal(await inApp.resolve("./said", `${root}/parts/other.ts`), "./said.ts");

		// And a plugin is asked for what nothing else has, once.
		assert.equal(await resolver.resolve("virtual:said", main), "/at/@id/virtual%3Asaid");
		await resolver.resolve("virtual:said", main);
		assert.deepEqual(await resolver.load("/@id/virtual%3Asaid"), { "id": "said", "code": "export {};" });
		assert.equal(asked.filter((each) => "specifier" in each && each.specifier === "virtual:said").length, 1);
	} finally {
		await fs.promises.rm(root, { "recursive": true });
	}
}
