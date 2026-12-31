import type { ResolvedCommandContext } from "just-bash/browser";
import type { CommandHost, CommandResult, Handler } from "../../catalog";
import { blobOid } from "../../../../shared/blob-oid";
import { EVAL_DIR } from "../../../../shared/evaluated";
import { pipedIn } from "../../bytes";
import { withPackages } from "../../session";
import { stoppable } from "../../stopping";

const VERSION = "10.0.0";

function parseSpec(spec: string): { "name": string; "version": string } {
	const at = spec.lastIndexOf("@");

	return at > 0
		? {
				"name": spec.slice(0, at),
				"version": spec.slice(at + 1)
			}
		: { "name": spec, "version": "latest" };
}

export async function inShell(getSession: CommandHost["session"], line: string, ctx: ResolvedCommandContext, env: Record<string, string> = {}): Promise<CommandResult> {
	const session = await getSession();
	const piped = pipedIn(ctx);
	const result = await stoppable(ctx.signal, async (own, signal) => session.exec(line, {
		"cwd": ctx.cwd,
		"env": {
			...ctx.exportedEnv ?? Object.fromEntries(ctx.env),
			...env,
			...own
		},
		"signal": signal,
		// (what's piped to npx is piped to the command it runs)
		...piped === undefined
			? {}
			: { "stdin": piped, "stdinKind": "bytes" }
	}));

	return { "stdout": result.stdout, "stderr": result.stderr, "exitCode": result.exitCode };
}

export function quote(word: string): string {
	return /^[\w./:=@%+-]+$/u.test(word)
		? word
		: `'${word.replaceAll("'", "'\\''")}'`;
}

const isResult = (value: unknown): value is CommandResult => typeof value === "object" && value !== null && "exitCode" in value;

export async function exec(name: string, getSession: CommandHost["session"], words: string[], ctx: ResolvedCommandContext): Promise<CommandResult> {
	const [command, ...args] = words[0] === "--"
		? words.slice(1)
		: words;

	if (command === undefined) {
		return { "stdout": "", "stderr": `${name}: which command? (${name} --help)\n`, "exitCode": 1 };
	}

	const bare = command.replace(/@.*$/u, "");

	if ((ctx.getRegisteredCommands?.() ?? []).includes(bare)) {
		return inShell(getSession, [bare, ...args].map(quote).join(" "), ctx);
	}

	return fromPackage(name, getSession, bare, args, ctx);
}

// A package's own command, whether or not this shell has one of its name.
export async function fromPackage(name: string, getSession: CommandHost["session"], bare: string, args: string[], ctx: ResolvedCommandContext): Promise<CommandResult> {
	const packages = (await dependenciesOf(ctx)).filter((each) => each !== bare);
	const script = binShim(name, bare, [bare, ...packages]);
	// (one file for a command, there after, so its runs are kept as the same program's)
	const shim = `${EVAL_DIR}/${bare}-${(await blobOid(script)).slice(0, 8)}.mjs`;

	await ctx.fs.mkdir(EVAL_DIR, { "recursive": true });
	await ctx.fs.writeFile(shim, script);

	return inShell(getSession, ["node", shim, ...args].map(quote).join(" "), ctx);
}

// A package's command, as npm's node_modules/.bin links it: the first of these packages whose package.json names it in
// its bin, run as node runs that file. A package from npm is fetched as the run first looks for it (F-48).
function binShim(name: string, bin: string, packages: string[]): string {
	return [
		"import { readFileSync } from \"node:fs\";",
		"import { createRequire } from \"node:module\";",
		"import * as path from \"node:path\";",
		"",
		"const require = createRequire(import.meta.url);",
		"",
		"let found = false;",
		"",
		`for (const each of ${JSON.stringify(packages)}) {`,
		"\tlet manifest;",
		"",
		"\ttry {",
		"\t\tmanifest = require.resolve(each + \"/package.json\");",
		"\t} catch {",
		"\t\tcontinue;",
		"\t}",
		"",
		"\tconst declared = JSON.parse(readFileSync(manifest, \"utf8\")).bin;",
		`\tconst file = typeof declared === "string" ? (each.split("/").pop() === ${JSON.stringify(bin)} ? declared : undefined) : declared?.[${JSON.stringify(bin)}];`,
		"",
		"\tif (file !== undefined && !found) {",
		"\t\tfound = true;",
		"\t\tprocess.argv[1] = path.join(path.dirname(manifest), file);",
		"\t\tawait import(process.argv[1]);",
		"\t}",
		"}",
		"",
		"if (!found) {",
		`\tconsole.error(${JSON.stringify(`${name}: no package here has a ${bin} command: it's run from a package this folder's package.json, or one above it, depends on.`)});`,
		"\tprocess.exitCode = 127;",
		"}",
		""
	].join("\n");
}

// The packages whose commands npm's node_modules/.bin would hold here: what the package.json files from the working
// directory up to the workspace's depend on.
async function dependenciesOf(ctx: ResolvedCommandContext): Promise<string[]> {
	const found = new Set<string>();

	for (let dir = ctx.cwd.replace(/\/$/u, ""); dir.startsWith("/workspace"); dir = dir.slice(0, dir.lastIndexOf("/"))) {
		const text = await ctx.fs.readFile(`${dir}/package.json`).catch((): undefined => undefined);
		const pkg = text === undefined
			? undefined
			: parsed("npx", text);

		if (pkg !== undefined && !isResult(pkg)) {
			const declared = [
				...Object.keys(pkg.dependencies ?? {}),
				...Object.keys(pkg.devDependencies ?? {})
			];

			for (const each of declared) {
				found.add(each);
			}
		}
	}

	return [...found];
}

async function manifestOf(name: string, ctx: ResolvedCommandContext): Promise<{ "path": string; "pkg": PackageJson } | CommandResult> {
	for (const path of [`${ctx.cwd.replace(/\/$/u, "")}/package.json`, "/workspace/package.json"]) {
		const text = await ctx.fs.readFile(path).catch((): undefined => undefined);

		if (text !== undefined) {
			const pkg = parsed(name, text);

			return isResult(pkg)
				? pkg
				: { "path": path, "pkg": pkg };
		}
	}

	return { "stdout": "", "stderr": `${name} error: no package.json found\n`, "exitCode": 1 };
}

interface PackageJson {
	"name"?: string;
	"version"?: string;
	"scripts"?: Record<string, string>;
	"dependencies"?: Record<string, string>;
	"devDependencies"?: Record<string, string>;
}

function parsed(name: string, text: string): PackageJson | CommandResult {
	try {
		return JSON.parse(text) as PackageJson;
	} catch {
		return { "stdout": "", "stderr": `${name} error: package.json is not valid JSON\n`, "exitCode": 1 };
	}
}

async function runScript(name: string, getSession: CommandHost["session"], script: string, args: string[], ctx: ResolvedCommandContext): Promise<CommandResult> {
	const manifest = await manifestOf(name, ctx);

	if (isResult(manifest)) {
		return manifest;
	}

	const { pkg } = manifest;

	const scripts = pkg.scripts ?? {};

	if (script === "") {
		const entries = Object.entries(scripts);

		return {
			"stdout": entries.length === 0
				? "no scripts in package.json\n"
				: `scripts in ${manifest.path}:\n${entries.map(([each, line]) => `  ${each}\n    ${line}`).join("\n")}\n`,
			"stderr": "",
			"exitCode": 0
		};
	}

	const command = scripts[script];

	if (command === undefined) {
		const available = Object.keys(scripts);

		return { "stdout": "", "stderr": `${name} error: Missing script: "${script}"${available.length > 0
			? `\navailable scripts: ${available.join(", ")}`
			: ""}\n`, "exitCode": 1 };
	}

	const passed = args[0] === "--"
		? args.slice(1)
		: args;

	return inShell(getSession, withPackages(passed.length > 0
		? `${command} ${passed.map(quote).join(" ")}`
		: command), ctx, { "npm_lifecycle_event": script });
}

async function installed(name: string, api: CommandHost["api"]): Promise<CommandResult> {
	const { syncVersions } = await import("../../../../npm/versions");
	const { installsLocally } = await import("../../../../npm/tarballs");
	const versions = await syncVersions(api);

	if (versions === undefined) {
		return { "stdout": "", "stderr": `${name}: the dependencies couldn't be resolved (the editor's log says why)\n`, "exitCode": 1 };
	}

	const entries = Object.entries(versions.packages);
	const linked = entries.filter(([, each]) => each.link !== undefined).map(([dependency, each]) => `  linked ${dependency} → ${each.link}\n`);
	const unpacked = entries.filter(([, each]) => each.link === undefined && installsLocally(each)).map(([dependency, each]) => `  unpacked ${dependency}@${each.version} from ${each.tarball}\n`);

	return { "stdout": `${linked.join("")}${unpacked.join("")}  ${entries.length} packages pinned in versions.json (.silo/, or .silo/local/ until the repository commits it); the rest load from the CDN as they're used.\n`, "stderr": "", "exitCode": 0 };
}

function handlers(name: string, getSession: CommandHost["session"], api?: CommandHost["api"]): Record<string, Handler> {
	const lifecycle = (script: string): Handler => async (config, ctx) => runScript(name, getSession, script, config.get("args") as string[], ctx);

	return {
		"install": async (config, ctx) => {
			const specs = config.get("packages") as string[];

			if (specs.length === 0) {
				return api === undefined
					? { "stdout": "  Dependencies resolve on the fly from esm.sh — no install step needed.\n  Run `npm run dev` to start the preview.\n", "stderr": "", "exitCode": 0 }
					: installed(name, api);
			}

			const manifest = await manifestOf(name, ctx);

			if (isResult(manifest)) {
				return manifest;
			}

			const { pkg } = manifest;

			const field = config.get("saveDev") === true
				? "devDependencies"
				: "dependencies";
			const added: string[] = [];

			pkg[field] ??= {};

			for (const spec of specs) {
				const { "name": dependency, version } = parseSpec(spec);

				pkg[field][dependency] = version;
				added.push(`${dependency}@${version}`);
			}

			await ctx.fs.writeFile(manifest.path, `${JSON.stringify(pkg, null, "\t")}\n`);

			return { "stdout": `  + ${added.join("\n  + ")}\n  added to package.json${field === "devDependencies"
				? " (dev)"
				: ""} — resolved from esm.sh on the next preview load.\n`, "stderr": "", "exitCode": 0 };
		},
		"uninstall": async (config, ctx) => {
			const names = config.get("packages") as string[];
			const manifest = await manifestOf(name, ctx);

			if (isResult(manifest)) {
				return manifest;
			}

			const { pkg } = manifest;

			const removed = names.filter((dependency) => (["dependencies", "devDependencies"] as const).some((field) => pkg[field]?.[dependency] !== undefined && delete pkg[field][dependency]));

			await ctx.fs.writeFile(manifest.path, `${JSON.stringify(pkg, null, "\t")}\n`);

			return {
				"stdout": removed.map((dependency) => `  - ${dependency}\n`).join(""),
				"stderr": names.filter((dependency) => !removed.includes(dependency)).map((dependency) => `${name}: ${dependency} isn't in package.json\n`).join(""),
				"exitCode": 0
			};
		},
		"ls": async (config, ctx) => {
			const manifest = await manifestOf(name, ctx);

			if (isResult(manifest)) {
				return manifest;
			}

			const { pkg } = manifest;
			const names = config.get("packages") as string[];

			const declared = [
				...Object.entries(pkg.dependencies ?? {}),
				...Object.entries(pkg.devDependencies ?? {}).map(([dependency, version]) => [dependency, version + " (dev)"] as const)
			].filter(([dependency]) => names.length === 0 || names.includes(dependency));
			const lines = declared.map(([dependency, version], index) => `${index === declared.length - 1
				? "└──"
				: "├──"} ${dependency}@${version}`);

			return { "stdout": `${pkg.name ?? "(unnamed)"}${pkg.version === undefined
				? ""
				: "@" + pkg.version} ${manifest.path.replace(/\/package\.json$/u, "")}\n${lines.length === 0
				? "└── (empty)"
				: lines.join("\n")}\n`, "stderr": "", "exitCode": names.length > 0 && lines.length === 0 ? 1 : 0 };
		},
		"run": async (config, ctx) => runScript(name, getSession, config.get("script") as string, config.get("args") as string[], ctx),
		"start": lifecycle("start"),
		"stop": lifecycle("stop"),
		"test": lifecycle("test"),
		"restart": lifecycle("restart"),
		"exec": async (config, ctx) => exec(name, getSession, config.get("command") as string[], ctx),
		"version": () => Promise.resolve({ "stdout": VERSION + "\n", "stderr": "", "exitCode": 0 })
	};
}

export function create({ session, api }: CommandHost): Record<string, Handler> {
	return handlers("npm", session, api);
}
