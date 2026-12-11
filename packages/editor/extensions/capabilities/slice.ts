import { isEntry } from "@brianjenkins94/util/env";
import { detect } from "@brianjenkins94/util/silo/detect";

// What the part of a package the code uses can reach (F-62, D-40): the bundler tree-shakes the package's own files from
// just the members the code imports, and detect reads what's left. Other packages and built-ins stay outside, each
// package its own baseline entry. A slice is narrower than the whole package where the package is modular; a CommonJS
// package that exports one object, or a bundled one, comes out whole, and one that can't be built is undefined, so the
// whole package's capabilities stand. The platform is neutral, so `process.env` reads stay. A package's own modules
// keep their side effects unless its manifest says it has none (`"sideEffects": false`), as a bundler would; importing a
// built-in or another package has none, since what that package can do is its own entry's.

// (rolldown's `rolldown(options)`, Node's or @rolldown/browser's, loosely typed: the calls made here)
export type Rolldown = (options: object) => Promise<{ "generate": (options: { "format": "es" }) => Promise<{ "output": { "code"?: string }[] }>; "close": () => Promise<void> }>;

interface Manifest { "exports"?: unknown; "module"?: string; "main"?: string; "sideEffects"?: unknown }

// (a manifest's entry for a subpath: its exports' import, node, require or default, else module or main)
function entryOf(manifest: Manifest, subpath: string): string | undefined {
	function pick(target: unknown): string | undefined {
		if (typeof target === "string") {
			return target;
		}

		if (target === null || typeof target !== "object") {
			return undefined;
		}

		const conditions = target as Record<string, unknown>;

		return pick(conditions["import"]) ?? pick(conditions["node"]) ?? pick(conditions["require"]) ?? pick(conditions["default"]);
	}

	const { exports } = manifest;

	if (exports !== undefined && exports !== null) {
		const keyed = typeof exports === "object" && Object.keys(exports).some((key) => key.startsWith("."));
		// (an exports map names each subpath; a bare export is the package's own entry)
		const target = keyed
			? (exports as Record<string, unknown>)[subpath]
			: subpath === "." && exports;
		const found = pick(target);

		if (found !== undefined || keyed) {
			return found?.replace(/^\.\//u, "");
		}
	}

	return subpath === "."
		? (manifest.module ?? manifest.main ?? "index.js").replace(/^\.\//u, "")
		: undefined;
}

// (the file a relative specifier names within the package, with Node's extension and index guesses)
function within(files: ReadonlyMap<string, string>, from: string, specifier: string): string | undefined {
	const parts: string[] = [];

	for (const part of (from.slice(0, from.lastIndexOf("/") + 1) + specifier).split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part !== "." && part !== "") {
			parts.push(part);
		}
	}

	const path = parts.join("/");

	return [
		path,
		`${path}.js`,
		`${path}.mjs`,
		`${path}.cjs`,
		`${path}/index.js`,
		`${path}/index.mjs`,
		`${path}/index.cjs`
	].find((candidate) => files.has(candidate));
}

// What the members of `spec` (the package `name` or a subpath of it) the code imports reach: `default` for a default
// import, `*` for the whole namespace. Undefined where the slice can't be built.
export async function sliceCaps(rolldown: Rolldown, name: string, files: ReadonlyMap<string, string>, spec: string, members: readonly string[]): Promise<string[] | undefined> {
	let manifest: Manifest;

	try {
		manifest = JSON.parse(files.get("package.json") ?? "{}") as Manifest;
	} catch {
		return undefined;
	}

	const subpath = spec === name
		? "."
		: `./${spec.slice(name.length + 1)}`;
	const entry = entryOf(manifest, subpath) ?? (subpath === "."
		? undefined
		: within(files, "", subpath));

	if (entry === undefined || !files.has(entry)) {
		return undefined;
	}

	const named = members.filter((member) => member !== "default" && member !== "*");
	const source = members.includes("*") || members.length === 0
		? `import * as M from ${JSON.stringify(spec)};\nconsole.log(M);`
		: [
				members.includes("default")
					? `import D from ${JSON.stringify(spec)};\nconsole.log(D);`
					: "",
				named.length > 0
					? `import { ${named.join(", ")} } from ${JSON.stringify(spec)};\nconsole.log(${named.join(", ")});`
					: ""
			].join("\n");

	try {
		const bundle = await rolldown({
			"input": "\0entry",
			"cwd": "/",
			"platform": "neutral",
			"logLevel": "silent",
			"treeshake": {
				"moduleSideEffects": (_id: string, external: boolean) => !external && manifest.sideEffects !== false
			},
			"plugins": [
				{
					"name": "silo-slice",
					"resolveId": function(specifier: string, importer?: string) {
						if (specifier === "\0entry") {
							return specifier;
						}

						if (specifier === spec) {
							return `pkg:${entry}`;
						}

						if ((specifier.startsWith("./") || specifier.startsWith("../")) && importer?.startsWith("pkg:") === true) {
							const found = within(files, importer.slice("pkg:".length), specifier);

							return found === undefined
								? { "id": specifier, "external": true }
								: `pkg:${found}`;
						}

						// (a built-in, or another package, its own entry)
						return { "id": specifier, "external": true };
					},
					"load": function(id: string) {
						if (id === "\0entry") {
							return source;
						}

						return id.startsWith("pkg:")
							? files.get(id.slice("pkg:".length)) ?? ""
							: null;
					}
				}
			]
		});

		try {
			const { output } = await bundle.generate({ "format": "es" });

			return [
				...new Set(output.flatMap((chunk) => detect(chunk.code ?? "")))
			].toSorted();
		} finally {
			await bundle.close();
		}
	} catch {
		return undefined;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { rolldown } = await import("@rolldown/browser") as unknown as { "rolldown": Rolldown };

	// A modular package with no side effects, as node-fetch says it has: each member reaches only its own module's
	// capability, a module whose top-level code builds on a built-in is left out when nothing of it is imported, and a
	// CLI no entry reaches is never in.
	const files = new Map([
		[
			"package.json",
			JSON.stringify({
				"name": "probe",
				"type": "module",
				"sideEffects": false,
				"exports": { ".": "./index.js", "./ping": "./ping.js" }
			})
		],
		["index.js", "export { save } from \"./save.js\";\nexport { load } from \"./load.js\";\nexport { ping } from \"./ping.js\";\nexport { agent } from \"./agent.js\";\nexport default function env() { return process.env.HOME; }\n"],
		["agent.js", "import http from \"node:http\";\nexport const agent = new http.Agent({ \"keepAlive\": true });\n"],
		["save.js", "import { writeFileSync } from \"node:fs\";\nexport const save = (p, d) => writeFileSync(p, d);\n"],
		["load.js", "import { readFileSync } from \"node:fs\";\nexport const load = (p) => readFileSync(p, \"utf8\");\n"],
		["ping.js", "export const ping = (u) => fetch(u);\n"],
		["cli.js", "require(\"child_process\").execSync(\"rm -rf /\");\n"]
	]);
	const slice = async (spec: string, members: string[]) => sliceCaps(rolldown, "probe", files, spec, members);

	assert.deepEqual(await slice("probe", ["load"]), ["fs:read"]);
	assert.deepEqual(await slice("probe", ["save", "ping"]), ["fs:write", "net"]);
	assert.deepEqual(await slice("probe", ["agent"]), ["net"]);
	// (a default import, its process.env read kept)
	assert.deepEqual(await slice("probe", ["default"]), ["env"]);
	// (a subpath, from its own entry)
	assert.deepEqual(await slice("probe/ping", ["ping"]), ["net"]);
	assert.deepEqual(await slice("probe", ["*"]), ["env", "fs:read", "fs:write", "net"]);
	// (a subpath the package doesn't have)
	assert.equal(await slice("probe/missing", ["x"]), undefined);
}
