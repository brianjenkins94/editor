import type * as vscodeApi from "vscode";
import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { runInSession } from "../../run/session";
import { nearest } from "./page-imports";

// (what the editor's vite stand-in says a plugin answered: run/vite.ts)
const ANSWER = /\0vite (.*)\n/u;

const CONFIGS = [
	"vite.config.ts",
	"vite.config.mts",
	"vite.config.js",
	"vite.config.mjs"
];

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

// A stylesheet a page's module imports from a package, as a module: linked, where the page's import map has it, so what
// it imports itself is found from there.
function stylesheet(specifier: string): string {
	return `const link = document.createElement("link");
link.rel = "stylesheet";
link.crossOrigin = "anonymous";
link.href = import.meta.resolve(${JSON.stringify(specifier)});
await new Promise((resolve, reject) => {
	link.onload = resolve;
	link.onerror = () => { reject(new Error("Unable to load " + link.href + ".")); };
	document.head.append(link);
});
`;
}

// What the folder's vite.config.ts's plugins make of an import: the config runs as a program does, kept as a run of its own.
async function madeBy(vscode: typeof vscodeApi, folder: string, specifier: string, say: (text: string) => void): Promise<string | undefined> {
	const config = CONFIGS.map((name) => `${folder}/${name}`).find((file) => fs.existsSync(file));

	if (config === undefined) {
		return undefined;
	}

	let out = "";

	const ended = await runInSession(vscode, config, {
		"title": "vite",
		"running": {
			"cwd": folder,
			"env": { "EDITOR_VITE_IMPORT": specifier },
			"log": function(line) {
				say(line + "\n");
			},
			"write": function(stream, text) {
				out += stream === "out"
					? text
					: "";
				say(text.replace(ANSWER, ""));
			},
			"stopped": new Promise(() => { /* it ends by itself */ })
		}
	}, { "noDebug": true, "quiet": true });
	const [, said] = ANSWER.exec(out) ?? [];

	if (said === undefined) {
		throw new Error(`${config} didn't say what its plugins make of ${specifier}${ended !== undefined && "error" in ended
			? `: ${ended.error}`
			: ""}.`);
	}

	const { code, error } = JSON.parse(said) as { "code"?: string; "error"?: string };

	if (error !== undefined) {
		throw new Error(error);
	}

	return code;
}

// What a page's bare imports are where its import map can't say: a file inside a package, a package's stylesheet, which a
// browser takes only as a module, and what the config's plugins make. The last two have an address of the server's own,
// which `load` answers.
export function createPageResolver(vscode: typeof vscodeApi, folder: string, address: string, imports: () => Record<string, string>, say: (text: string) => void) {
	const made = new Map<string, Promise<string | undefined>>();

	return {
		"resolve": async function(specifier: string): Promise<string | undefined> {
			if (!BARE.test(specifier)) {
				return undefined;
			}

			const mapped = addressIn(imports(), specifier);

			if (mapped !== undefined) {
				return specifier.endsWith(".css")
					? address + STYLES + specifier
					: fileAt(imports(), specifier);
			}

			const making = made.get(specifier) ?? madeBy(vscode, folder, specifier, say);

			made.set(specifier, making);

			return await making === undefined
				? undefined
				: address + MADE + encodeURIComponent(specifier);
		},
		"load": async function(pathname: string): Promise<string | undefined> {
			if (pathname.startsWith("/" + STYLES)) {
				return stylesheet(decodeURIComponent(pathname.slice(STYLES.length + 1)));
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

		const resolver = createPageResolver(undefined, `${root}/app`, "/at/", () => ({ "ms": "https://esm.sh/ms@2.1.3?dev", "ms/": "https://esm.sh/ms@2.1.3&dev/" }), () => { /* nothing runs */ });

		// What the import map has is the browser's to find, but for a stylesheet, which the server makes a module of.
		assert.equal(await resolver.resolve("ms"), undefined);
		assert.equal(await resolver.resolve("./ms.css"), undefined);
		assert.equal(await resolver.resolve("ms/all.css"), "/at/@css/ms/all.css");
		assert.match(await resolver.load("/@css/ms/all.css"), /import\.meta\.resolve\("ms\/all\.css"\)/u);

		// Nor is a file inside a package, which comes unbundled, so what two of them share is one module.
		assert.equal(await resolver.resolve("ms/dist/one.js"), "https://esm.sh/ms@2.1.3/dist/one.js?dev&bundle=false");

		// And with no config, there are no plugins to ask.
		assert.equal(await resolver.resolve("virtual:deployment"), undefined);
	} finally {
		await fs.promises.rm(root, { "recursive": true });
	}
}
