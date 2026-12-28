import type * as vscodeApi from "vscode";
import type { Manifest } from "./tarballs";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { keptAt, REFS_DIR } from "@brianjenkins94/editor-api/git";
import { isEntry } from "@brianjenkins94/util/env";
import { logger } from "@brianjenkins94/util/logger";
import { SILO_DIR, versionsPath } from "@brianjenkins94/util/silo/layout";
import semver from "semver";
import { loading } from "../workbench/programs/doing";
import { splitPackage } from "./split-package";
import { installedWith, installsLocally, tarballUrl } from "./tarballs";

const MIN_AGE_DAYS = 7;

const MODULE_NOT_FOUND = /^Cannot find module '([^']+)'/u;
const TYPES_NOT_FOUND = /^Cannot find type definition file for '([^']+)'/u;
const DECLARATIONS_NOT_FOUND = /^Could not find a declaration file for module '([^']+)'/u;
const FILE_NOT_FOUND = /^File '([^']+)' not found/u;

function packagesNotFound(message: string): string[] {
	const named = (MODULE_NOT_FOUND.exec(message) ?? FILE_NOT_FOUND.exec(message))?.[1];
	const types = TYPES_NOT_FOUND.exec(message)?.[1];
	const undeclared = DECLARATIONS_NOT_FOUND.exec(message)?.[1];

	// (found, without declarations of its own: they're in its @types package, a scoped one's named scope__name)
	if (undeclared !== undefined) {
		return [`@types/${splitPackage(undeclared).pkg.replace(/^@/u, "").replace("/", "__")}`];
	}

	if (types !== undefined) {
		const { pkg } = splitPackage(types);

		return [pkg, `@types/${pkg}`];
	}

	return named === undefined
		? []
		: [splitPackage(named).pkg];
}

const STALE_SETTLE_MS = 1000;

const STALE_SPACING_MS = 10_000;

const STALE_RELOADS = 3;

const log = logger({ "source": "workbench" });

export interface Resolved { "version": string; "range": string; "young"?: true; "tarball"?: string; "dependencies"?: string[]; "platform"?: true; "link"?: string; "alias"?: string; "nested"?: Record<string, string> }

function aliasOf(range: string): { "name": string; "range": string } | undefined {
	const match = /^npm:((?:@[^/@]+\/)?[^/@]+)(?:@(.*))?$/u.exec(range);

	return match === null
		? undefined
		: { "name": match[1], "range": match[2] ?? "latest" };
}

export const pinned: Record<string, string> = {};

const installedLocally = new Set<string>();

export const aliases: Record<string, string> = {};

function repin(packages: Record<string, Resolved>): void {
	for (const name of Object.keys(pinned)) {
		delete pinned[name];
	}

	installedLocally.clear();

	for (const name of Object.keys(aliases)) {
		delete aliases[name];
	}

	for (const [name, each] of Object.entries(packages)) {
		if (installsLocally(each)) {
			installedLocally.add(name);
		} else {
			pinned[name] = each.version;

			if (each.alias !== undefined) {
				aliases[name] = each.alias;
			}
		}
	}
}

function linkedFolder(dir: string, range: string): string {
	const parts: string[] = [];

	for (const part of `${dir}/${range.replace(/^(?:file|link):/u, "")}`.split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part !== "" && part !== ".") {
			parts.push(part);
		}
	}

	return parts.join("/");
}

export interface VersionsFile { "resolvedAt": string; "minAgeDays": number; "from": "package-lock.json" | "package.json"; "format"?: number; "packages": Record<string, Resolved> }

const FORMAT = 7;

export interface Published { "version": string; "at": string; "latest"?: boolean }

const PARALLEL = 8;
const RESOLVING = 32;

function choose(versions: readonly Published[], range: string, cutoff: number): { "version": string; "young": boolean } | undefined {
	const tagged = versions.find((each) => each.latest === true)?.version;
	const pick = (pool: readonly Published[]): string | undefined => {
		const candidates = pool.map((each) => each.version).filter((version) => semver.valid(version) !== null);

		if (range === "" || range === "*" || range === "latest") {
			const stable = candidates.filter((version) => semver.prerelease(version) === null && (tagged === undefined || semver.lte(version, tagged)));

			return stable.toSorted(semver.rcompare)[0] ?? undefined;
		}

		return semver.validRange(range) === null
			? undefined
			: semver.maxSatisfying(candidates, range) ?? undefined;
	};

	const old = pick(versions.filter((each) => Date.parse(each.at) <= cutoff));

	if (old !== undefined) {
		return { "version": old, "young": false };
	}

	const any = pick(versions);

	return any === undefined
		? undefined
		: { "version": any, "young": true };
}

const publishedOf = new Map<string, Promise<Published[]>>();

function published(name: string): Promise<Published[]> {
	if (!publishedOf.has(name)) {
		publishedOf.set(name, fetch(`https://api.deps.dev/v3/systems/npm/packages/${encodeURIComponent(name)}`).then(async (response) => {
			if (!response.ok) {
				throw new Error(`deps.dev: ${response.status} for ${name}`);
			}

			const { versions } = await response.json() as { "versions": { "versionKey": { "version": string }; "publishedAt"?: string; "isDefault"?: boolean }[] };

			return versions.filter((each) => each.publishedAt !== undefined).map((each) => ({
				"version": each.versionKey.version,
				"at": each.publishedAt,
				...each.isDefault === true
					? { "latest": true }
					: {}
			}));
		}).catch((error: unknown) => {
			publishedOf.delete(name);

			throw error;
		}));
	}

	return publishedOf.get(name);
}

// Whether a package is built for an OS or a CPU the editor isn't, by its manifest's list as npm reads one: those it's for,
// or, each with a "!", those it isn't. A program here is told it runs on linux, and a WebAssembly build, as rolldown's
// @rolldown/binding-wasm32-wasi, is for the editor's own CPU, so a package that falls back to it runs (D-27).
const leavesOut = (list: unknown, own: string): boolean => Array.isArray(list) && (list.includes("!" + own) || (!list.includes(own) && list.some((each) => !String(each).startsWith("!"))));
const isPlatform = (manifest: { "os"?: unknown; "cpu"?: unknown }): boolean => leavesOut(manifest.os, "linux") || leavesOut(manifest.cpu, "wasm32");

// A package whose only builds are native ones, by the package its authors publish its WebAssembly build as, at the same
// versions: the editor resolves it as that one, as an npm alias would, so vite minifies CSS there (D-55).
const WASM_BUILDS: Record<string, string> = { "lightningcss": "lightningcss-wasm" };

function wasmBuild(name: string, version: string): Pick<Resolved, "alias" | "tarball"> {
	const source = WASM_BUILDS[name];

	return source === undefined
		? {}
		: { "alias": source, "tarball": tarballUrl(source, version) };
}

// What a version depends on, and of that, what it takes from whoever installs it, its peers.
interface Depends { "dependencies": Record<string, string>; "peers": string[]; "platform": boolean }

async function manifestOf(name: string, version: string): Promise<Depends> {
	const response = await fetch(`https://registry.npmjs.org/${name}/${version}`);

	if (!response.ok) {
		throw new Error(`registry: ${response.status} for ${name}@${version}`);
	}

	const manifest = await response.json() as Manifest;

	return {
		"dependencies": installedWith(manifest),
		"peers": Object.keys(manifest.peerDependencies ?? {}).filter((peer) => manifest.dependencies?.[peer] === undefined),
		"platform": isPlatform(manifest)
	};
}

// (a peer is its installer's one copy, though its range asks for another: a copy of its own would be a second React)
const ownOf = ({ dependencies, peers }: Depends): Record<string, string> => Object.fromEntries(Object.entries(dependencies).filter(([name]) => !peers.includes(name)));

const resolvable = (range: string): boolean => !/^(?:file|link|workspace|git|git\+[a-z]+|https?|npm):|\//u.test(range);

async function resolveVersions(roots: Record<string, string>, { minAgeDays = MIN_AGE_DAYS, now = Date.now(), known = {} }: { "minAgeDays"?: number; "now"?: number; "known"?: Record<string, Resolved> } = {}): Promise<Record<string, Resolved>> {
	const cutoff = now - minAgeDays * 24 * 60 * 60 * 1000;
	const resolved: Record<string, Resolved> = { ...known };
	const queue: [string, string][] = Object.entries(roots);
	const ranges = new Map<string, Record<string, string>>();
	const unread = Object.entries(known).filter(([, each]) => each.dependencies === undefined);

	for (let at = 0; at < unread.length; at += PARALLEL) {
		await Promise.all(unread.slice(at, at + PARALLEL).map(async ([name, each]) => {
			const manifest = await manifestOf(each.alias ?? WASM_BUILDS[name] ?? name, each.version).catch(() => undefined);

			if (manifest !== undefined) {
				resolved[name] = {
					...each,
					...wasmBuild(name, each.version),
					"dependencies": Object.keys(manifest.dependencies).toSorted(),
					...manifest.platform
						? { "platform": true as const }
						: {}
				};
				ranges.set(name, ownOf(manifest));
				queue.push(...Object.entries<string>(manifest.dependencies));
			}
		}));
	}

	// (each package is asked for as soon as one before it is answered, not in batches that wait on their slowest: a
	// repository's first resolution asks about a thousand)
	const started = new Set<string>();
	let drained: PromiseWithResolvers<void>;
	let running = 0;

	function answered(): void {
		running -= 1;
		next();
	}

	function next(): void {
		while (running < RESOLVING && queue.length > 0) {
			const [name, range] = queue.shift();

			if (!started.has(name) && !(name in resolved) && (resolvable(range) || aliasOf(range) !== undefined)) {
				started.add(name);
				running += 1;
				void resolveOne(name, range).finally(answered);
			}
		}

		if (running === 0 && queue.length === 0) {
			drained.resolve();
		}
	}

	async function resolveOne(name: string, range: string): Promise<void> {
		try {
			const alias = aliasOf(range);
			const source = alias?.name ?? WASM_BUILDS[name] ?? name;
			const chosen = choose(await published(source), alias?.range ?? range, cutoff);

			if (chosen !== undefined && !(name in resolved)) {
				const manifest = await manifestOf(source, chosen.version);

				resolved[name] ??= {
					"version": chosen.version,
					"range": range,
					...chosen.young
						? { "young": true as const }
						: {},
					...alias === undefined
						? wasmBuild(name, chosen.version)
						: {
								"alias": source,
								"tarball": tarballUrl(source, chosen.version)
							},
					"dependencies": Object.keys(manifest.dependencies).toSorted(),
					...manifest.platform
						? { "platform": true as const }
						: {}
				};
				ranges.set(name, ownOf(manifest));
				queue.push(...Object.entries<string>(manifest.dependencies));
			}
		} catch {
		}
	}

	// (until nothing queued is left to ask about)
	async function drain(): Promise<void> {
		drained = Promise.withResolvers<void>();
		next();

		return drained.promise;
	}

	await drain();

	// (and what each version nested depends on, asked for by the package it's nested under, as npm puts it beside it)
	// (or under that version, where the package asks for another of its own)
	const beneath: Beneath[] = [];

	async function nest(): Promise<Nested[]> {
		const nested = await nestUnsatisfied(resolved, ranges, cutoff);

		return nested.length > 0
			? nested
			: nestBeneath(resolved, beneath, cutoff);
	}

	for (let wanted = await nest(); wanted.length > 0; wanted = await nest()) {
		for (const { parent, name, dependencies, own } of wanted) {
			beneath.push(...Object.entries(own).map(([dependency, range]) => ({
				"parent": parent,
				"under": name,
				"name": dependency,
				"range": range
			})));
			ranges.set(parent, {
				...own,
				...ranges.get(parent)
			});
			resolved[parent] = {
				...resolved[parent],
				"dependencies": [
					...new Set([
						...resolved[parent].dependencies ?? [],
						...Object.keys(dependencies)
					])
				].toSorted()
			};
			queue.push(...Object.entries(dependencies));
		}

		await drain();
	}

	// (only what the roots reach is kept: a pin nothing depends on any more, as util's peers once it made them optional,
	// is dropped, so a run's look for it finds nothing rather than fetching it)
	const reached = new Set<string>();
	const reaching = Object.keys(roots);

	while (reaching.length > 0) {
		const name = reaching.pop();

		if (!reached.has(name) && resolved[name] !== undefined) {
			reached.add(name);
			reaching.push(...resolved[name].dependencies ?? [], ...Object.keys(resolved[name].nested ?? {}));
		}
	}

	return Object.fromEntries(Object.entries(resolved).filter(([name]) => reached.has(name)).toSorted(([one], [other]) => one.localeCompare(other)));
}

// What a version nested under `parent`, at `under`, depends on.
interface Beneath { "parent": string; "under": string; "name": string; "range": string }

// A version nested under `parent`, by its path in the parent's node_modules, with what it depends on, and what of that isn't
// a peer.
interface Nested { "parent": string; "name": string; "dependencies": Record<string, string>; "own": Record<string, string> }

// Whether the version of a package found, `version` or the one kept by its name, is one its range doesn't take.
function unsatisfied(kept: Resolved | undefined, range: string, version = kept?.version): boolean {
	return kept !== undefined && kept.link === undefined && kept.alias === undefined && resolvable(range) && semver.validRange(range) !== null && !semver.satisfies(version, range, { "includePrerelease": true });
}

// Nests a version under each package whose range the one kept by its name doesn't satisfy, and says what each it nested
// depends on.
async function nestUnsatisfied(resolved: Record<string, Resolved>, ranges: Map<string, Record<string, string>>, cutoff: number): Promise<Nested[]> {
	return nestAll(resolved, [...ranges].flatMap(([parent, dependencies]) => Object.entries(dependencies)
		.filter(([name, range]) => resolved[parent]?.nested?.[name] === undefined && unsatisfied(resolved[name], range))
		.map(([name, range]) => ({
			"parent": parent,
			"path": name,
			"name": name,
			"range": range
		}))), cutoff);
}

// Nests a version under each nested one whose range the one it finds doesn't satisfy, as npm does: eslint-plugin-unicorn's
// own entities isn't the one its parse5 takes.
async function nestBeneath(resolved: Record<string, Resolved>, beneath: Beneath[], cutoff: number): Promise<Nested[]> {
	return nestAll(resolved, beneath.filter(function({ parent, under, name, range }) {
		const nested = resolved[parent]?.nested ?? {};
		let found: string | undefined;

		// (it looks in its own node_modules, then in that of each it's under)
		for (let at = under; at !== "" && found === undefined; at = at.slice(0, Math.max(0, at.lastIndexOf("/node_modules/")))) {
			found = nested[`${at}/node_modules/${name}`];
		}

		return unsatisfied(resolved[name], range, found ?? nested[name]);
	}).map(({ parent, under, name, range }) => ({
		"parent": parent,
		"path": `${under}/node_modules/${name}`,
		"name": name,
		"range": range
	})), cutoff);
}

async function nestAll(resolved: Record<string, Resolved>, wanted: { "parent": string; "path": string; "name": string; "range": string }[], cutoff: number): Promise<Nested[]> {
	const depending: Nested[] = [];

	for (let at = 0; at < wanted.length; at += PARALLEL) {
		await Promise.all(wanted.slice(at, at + PARALLEL).map(async ({ parent, "path": under, name, range }) => {
			const chosen = choose(await published(name).catch(() => []), range, cutoff);

			if (chosen !== undefined && resolved[parent] !== undefined) {
				resolved[parent] = {
					...resolved[parent],
					"nested": { ...resolved[parent].nested, [under]: chosen.version }
				};

				const manifest = await manifestOf(name, chosen.version).catch(() => undefined);

				if (manifest !== undefined && Object.keys(manifest.dependencies).length > 0) {
					depending.push({ "parent": parent, "name": under, "dependencies": manifest.dependencies, "own": ownOf(manifest) });
				}
			}
		}));
	}

	return depending;
}

function lockedVersions(lock: { "packages"?: Record<string, { "version"?: string; "resolved"?: string; "link"?: boolean; "os"?: unknown; "cpu"?: unknown } & Partial<Record<"dependencies" | "peerDependencies" | "optionalDependencies", Record<string, string>>>> }, dir = ""): Record<string, Resolved> {
	const locked: Record<string, Resolved> = {};

	for (const [path, entry] of Object.entries(lock.packages ?? {}).toSorted(([one], [other]) => one.split("node_modules/").length - other.split("node_modules/").length)) {
		const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);

		if (path.includes("node_modules/") && entry.link === true && entry.resolved !== undefined && !(name in locked)) {
			locked[name] = {
				"version": entry.version ?? "0.0.0",
				"range": `file:${entry.resolved}`,
				"link": linkedFolder(dir, entry.resolved)
			};
		} else if (path.includes("node_modules/") && entry.version !== undefined && entry.link !== true && !(name in locked)) {
			const dependencies = Object.keys({
				...entry.peerDependencies,
				...entry.optionalDependencies,
				...entry.dependencies
			}).toSorted();

			locked[name] = {
				"version": entry.version,
				"range": entry.version,
				...entry.resolved?.startsWith("https://") === true
					? { "tarball": entry.resolved }
					: {},
				"dependencies": dependencies,
				...isPlatform(entry)
					? { "platform": true as const }
					: {}
			};
		} else if (entry.version !== undefined && entry.link !== true && /^node_modules\/(?:@[^/]+\/)?[^/]+\/node_modules\/(?:@[^/]+\/)?[^/]+$/u.test(path)) {
			const [, parent] = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(path);

			if (locked[parent] !== undefined && locked[name]?.version !== entry.version) {
				locked[parent] = {
					...locked[parent],
					"nested": { ...locked[parent].nested, [name]: entry.version }
				};
			}
		}
	}

	return locked;
}

function dependenciesOf(manifests: { "dir": string; "manifest": unknown }[]): { "roots": Record<string, string>; "local": Record<string, Resolved> } {
	const roots: Record<string, string> = {};
	const local: Record<string, Resolved> = {};

	for (const { dir, manifest } of manifests) {
		const { dependencies, devDependencies } = (manifest ?? {}) as Partial<Record<"dependencies" | "devDependencies", Record<string, string>>>;

		for (const [name, range] of Object.entries({
			...devDependencies,
			...dependencies
		})) {
			if (/^(?:file|link):/u.test(range)) {
				local[name] = local[name]?.link === undefined
					? {
							"version": "0.0.0",
							"range": range,
							"link": linkedFolder(dir, range)
						}
					: local[name];
			} else if (/^https?:\/\//u.test(range)) {
				local[name] ??= { "version": "0.0.0", "range": range, "tarball": range };
			} else {
				roots[name] ??= range;
			}
		}
	}

	return { "roots": roots, "local": local };
}

async function installOwn(vscode: typeof vscodeApi, root: string, dependencies: Record<string, Resolved>, known: Record<string, Resolved>): ReturnType<typeof import("./install-locally").install> {
	const ours = Object.fromEntries(Object.entries(dependencies).filter(([, each]) => installsLocally(each)).map(([name, each]): [string, Resolved] => [
		name,
		known[name]?.range === each.range
			? known[name]
			: each
	]));
	const { install } = await import("./install-locally");

	for (const name of Object.keys(ours)) {
		installedLocally.add(name);
	}

	return install(vscode, root, ours);
}

const TYPES_WAIT_AT_MOST_MS = 10_000;

const { "promise": installedOnce, "resolve": installedFirst } = Promise.withResolvers<void>();
let typed = false;

// TypeScript's server starts once the workspace's own packages are where it looks for them: links aren't kept through a
// reload, so they're made as the workspace opens, and a server started before them loads every project twice.
export async function beforeTypes(): Promise<void> {
	await Promise.race([installedOnce, new Promise((resolve) => {
		setTimeout(resolve, TYPES_WAIT_AT_MOST_MS);
	})]);
	typed = true;
}

let syncing: Promise<VersionsFile | undefined> = Promise.resolve(undefined);
let queued = false;

export function syncVersions(vscode: typeof vscodeApi, root = "/workspace"): Promise<VersionsFile | undefined> {
	if (queued) {
		return syncing;
	}

	queued = true;
	syncing = syncing.then(async () => {
		queued = false;

		const read = async (file: vscodeApi.Uri): Promise<unknown> => JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(file))) as unknown;
		const lock = await read(vscode.Uri.file(`${root}/package-lock.json`)).catch(() => undefined) as Parameters<typeof lockedVersions>[0] | undefined;
		const files = (await vscode.workspace.findFiles("**/package.json", `{**/node_modules/**,**/${SILO_DIR}/**,${REFS_DIR}/**}`)).toSorted((one, other) => one.path.length - other.path.length);
		const { roots, local } = dependenciesOf(await Promise.all(files.map(async (file) => ({
			"dir": file.path.slice(root.length + 1, file.path.lastIndexOf("/")),
			"manifest": await read(file).catch(() => undefined)
		}))));

		const at = await keptAt(versionsPath(), async (path) => Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(`${root}/${path}`))).then(() => true, () => false));
		const uri = vscode.Uri.file(`${root}/${at}`);
		const before = await read(uri).catch(() => undefined) as VersionsFile | undefined;
		const kept = Object.entries(before?.from === "package.json"
			? before.packages
			: {}).filter(([name, each]) => (roots[name] ?? local[name]?.range) === undefined || (roots[name] ?? local[name]?.range) === each.range);
		const known = Object.fromEntries(before?.format === FORMAT
			? kept
			: kept.map(([name, { "dependencies": _, "nested": _nested, "platform": _platform, ...each }]) => [name, each]));
		const locked = lock?.packages === undefined
			? undefined
			: lockedVersions(lock);
		const { installed, wants, changed } = await installOwn(vscode, root, {
			...locked,
			...local
		}, known);
		const from = lock?.packages === undefined
			? "package.json"
			: "package-lock.json";
		const file = (packages: Record<string, Resolved>): VersionsFile => ({
			"resolvedAt": new Date().toISOString(),
			"minAgeDays": MIN_AGE_DAYS,
			"from": from,
			"format": FORMAT,
			"packages": packages
		});
		const linked = {
			...before?.packages,
			...installed
		};

		if (JSON.stringify(linked) !== JSON.stringify(before?.packages)) {
			await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(file(linked), undefined, 2) + "\n"));
		}

		installedFirst();

		if (changed && typed) {
			void vscode.commands.executeCommand("typescript.reloadProjects");
		}

		const theirs = Object.fromEntries(Object.entries(wants).filter(([name]) => !(name in (locked ?? roots))));
		// (what the workspace installs itself is a root too, and with a lockfile, all it locks)
		const ours = Object.fromEntries(Object.entries({
			...locked,
			...installed
		}).map(([name, each]) => [name, each.range ?? each.version]));
		const packages = locked === undefined
			? await resolveVersions({
					...theirs,
					...roots,
					...ours
				}, {
					"known": {
						...known,
						...installed
					}
				})
			: await resolveVersions({
					...theirs,
					...ours
				}, {
					"known": {
						...locked,
						...installed
					}
				});

		repin(packages);

		const now = file(packages);

		if (before?.format === FORMAT && JSON.stringify(before.packages) === JSON.stringify(packages)) {
			return before;
		}

		await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(now, undefined, 2) + "\n"));

		const young = Object.entries(packages).filter(([, each]) => each.young === true).map(([name, each]) => `${name}@${each.version}`);

		console.info(`[versions] ${Object.keys(packages).length} packages, from ${now.from}${now.from === "package.json"
			? `, nothing younger than ${MIN_AGE_DAYS} days`
			: ""}`);

		if (young.length > 0) {
			console.warn(`[versions] nothing ${MIN_AGE_DAYS} days old satisfies these ranges, so their newest is used: ${young.join(", ")}`);
		}

		return now;
	}).catch((error: unknown) => {
		installedFirst();
		console.error("[versions] couldn't be resolved:", failureText(error));

		return undefined;
	});

	loading("Working out packages' versions", syncing);

	return syncing;
}

export function watchVersions(vscode: typeof vscodeApi): vscodeApi.Disposable {
	const watcher = vscode.workspace.createFileSystemWatcher("**/{package.json,package-lock.json}");
	const reloads = new Map<string, number>();
	let lastReload = 0;
	let pending: ReturnType<typeof setTimeout> | undefined;
	const stale = (): void => {
		const missing = [
			...new Set(vscode.languages.getDiagnostics().flatMap(([, diagnostics]) => diagnostics).filter((diagnostic) => diagnostic.source === "ts").flatMap((diagnostic) => packagesNotFound(diagnostic.message)))
		].filter((name) => pinned[name] !== undefined && (reloads.get(name) ?? 0) < STALE_RELOADS);

		if (missing.length === 0) {
			return;
		}

		const wait = lastReload + STALE_SPACING_MS - performance.now();

		if (wait > 0) {
			clearTimeout(pending);
			pending = setTimeout(stale, wait);

			return;
		}

		for (const name of missing) {
			reloads.set(name, (reloads.get(name) ?? 0) + 1);
		}

		lastReload = performance.now();
		log.info("TypeScript can't find packages that are pinned: its projects reloaded", {
			"packages": missing.join(","),
			"tries": Math.max(...missing.map((name) => reloads.get(name) ?? 0))
		});
		void vscode.commands.executeCommand("typescript.reloadProjects");
		clearTimeout(pending);
		pending = setTimeout(stale, STALE_SPACING_MS);
	};

	// (what a manifest now pins can be what TypeScript couldn't find, an error that's there already)
	const changed = (uri: vscodeApi.Uri): void => {
		if (!uri.path.includes("/node_modules/")) {
			void syncVersions(vscode).then(stale);
		}
	};

	const listeners = [
		watcher.onDidCreate(changed),
		watcher.onDidChange(changed),
		watcher.onDidDelete(changed),
		vscode.languages.onDidChangeDiagnostics(() => {
			clearTimeout(pending);
			pending = setTimeout(stale, STALE_SETTLE_MS);
		})
	];

	void syncVersions(vscode).then(stale);

	return new vscode.Disposable(() => {
		for (const listener of [...listeners, watcher]) {
			listener.dispose();
		}
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { fs } = await import("@zenfs/core");
	const { tarballOf } = await import("../test/tarball-stand-in");
	const { vscodeStandIn } = await import("../test/vscode-stand-in");

	// What TypeScript looks for and can't find: the package, or where its declarations are.
	assert.deepEqual(packagesNotFound("Cannot find module 'react/jsx-runtime' or its corresponding type declarations."), ["react"]);
	assert.deepEqual(packagesNotFound("Could not find a declaration file for module 'ms'. '/workspace/node_modules/ms/index.js' implicitly has an 'any' type."), ["@types/ms"]);
	assert.deepEqual(packagesNotFound("Could not find a declaration file for module '@babel/core'."), ["@types/babel__core"]);
	assert.deepEqual(packagesNotFound("Type 'number' is not assignable to type 'string'."), []);

	const DAY = 24 * 60 * 60 * 1000;
	const PAGES = "https://brianjenkins94.github.io/lib/util@latest.tgz";
	const at = (version: string, days: number, latest = false) => ({
		"versionKey": { "version": version },
		"publishedAt": new Date(Date.now() - days * DAY).toISOString(),
		...latest
			? { "isDefault": true }
			: {}
	});
	// What deps.dev says each package published, and when; npm's registry, each version's manifest.
	const PUBLISHED = {
		"ms": [
			at("2.1.2", 400),
			at("2.1.3", 30),
			at("2.2.0", 3, true)
		],
		"left-pad": [
			at("1.0.0", 2, true)
		],
		"typescript": [
			at("6.0.3", 60, true),
			at("7.1.0-dev.20261107.1", 20)
		],
		"ignore": [
			at("5.3.2", 400),
			at("7.0.5", 300, true)
		],
		"isomorphic-git": [
			at("1.30.0", 300, true)
		],
		"semver": [
			at("7.7.3", 90, true)
		],
		"eslint-plugin-unicorn": [
			at("78.0.0", 20, true)
		],
		"parse5": [
			at("7.3.0", 500),
			at("8.1.1", 30, true)
		],
		"lightningcss-wasm": [
			at("1.33.0", 90, true)
		],
		"fsevents": [
			at("2.3.3", 400, true)
		],
		"react": [
			at("18.3.1", 400),
			at("19.2.0", 60, true)
		],
		"react-tabs": [
			at("5.0.0", 400, true)
		],
		"unixy": [
			at("1.0.0", 400, true)
		],
		"entities": [
			at("7.0.1", 400),
			at("8.1.0", 60),
			at("9.0.0", 40, true)
		]
	};
	const MANIFESTS = {
		"isomorphic-git/1.30.0": {
			"dependencies": { "ignore": "^5.1.4" }
		},
		"ignore/5.3.2": {
			"dependencies": { "left-pad": "^1", "ms": "2.1.2" }
		},
		"eslint-plugin-unicorn/78.0.0": {
			"dependencies": { "entities": "^8.1.0", "parse5": "^8.0.1" }
		},
		"lightningcss-wasm/1.33.0": {
			"dependencies": { "ms": "^2" }
		},
		"parse5/8.1.1": {
			"dependencies": { "entities": "^9.0.0" }
		},
		"fsevents/2.3.3": {
			"os": ["darwin"]
		},
		"react-tabs/5.0.0": {
			"peerDependencies": { "react": "^18" }
		},
		"unixy/1.0.0": {
			"os": ["!win32"],
			"optionalDependencies": { "fsevents": "^2" }
		}
	};
	const fetched: string[] = [];

	globalThis.fetch = async function(url) {
		const asked = String(url);
		const name = /systems\/npm\/packages\/(.+)$/u.exec(asked)?.[1];

		fetched.push(asked);

		if (name !== undefined) {
			return Promise.resolve(Response.json({ "versions": PUBLISHED[decodeURIComponent(name)] ?? [] }));
		}

		if (asked === PAGES) {
			return Promise.resolve(new Response(tarballOf({
				"package.json": JSON.stringify({
					"name": "@brianjenkins94/util",
					"version": "1.2.3",
					"dependencies": { "semver": "^7" }
				}),
				"env.js": "export const isCI = false;\n"
			})));
		}

		const version = /^https:\/\/registry\.npmjs\.org\/(.+\/[^/]+)$/u.exec(asked)?.[1];

		return Promise.resolve(version === undefined
			? new Response("", { "status": 404 })
			: Response.json(MANIFESTS[version] ?? {}));
	};

	// The newest version that's been out for a week, and the newest of all only when nothing that old satisfies the range.
	const resolved = await resolveVersions({ "ms": "^2", "left-pad": "^1" });

	assert.deepEqual(resolved["ms"], { "version": "2.1.3", "range": "^2", "dependencies": [] });
	assert.deepEqual(resolved["left-pad"], {
		"version": "1.0.0",
		"range": "^1",
		"young": true,
		"dependencies": []
	});

	// An npm alias resolves as the package it names, kept under its own name with that package's tarball.
	const aliased = await resolveVersions({ "typescript": "^6", "typescript-7": "npm:typescript@7.1.0-dev.20261107.1" });

	assert.equal(aliased["typescript"].version, "6.0.3");
	assert.deepEqual(aliased["typescript-7"], {
		"version": "7.1.0-dev.20261107.1",
		"range": "npm:typescript@7.1.0-dev.20261107.1",
		"alias": "typescript",
		"tarball": "https://registry.npmjs.org/typescript/-/typescript-7.1.0-dev.20261107.1.tgz",
		"dependencies": []
	});
	assert.ok(!fetched.some((url) => url.includes("typescript-7")));

	// A package with only native builds resolves as its WebAssembly one, under its own name, as does one pinned before.
	for (const known of [undefined, { "lightningcss": { "version": "1.33.0", "range": "^1.33.0" } }]) {
		assert.deepEqual((await resolveVersions({ "lightningcss": "^1.33.0" }, { "known": known }))["lightningcss"], {
			"version": "1.33.0",
			"range": "^1.33.0",
			"alias": "lightningcss-wasm",
			"tarball": "https://registry.npmjs.org/lightningcss-wasm/-/lightningcss-wasm-1.33.0.tgz",
			"dependencies": ["ms"]
		});
	}

	// A pin kept from before that nothing reaches any more is dropped, as util's peers were once it made them optional.
	const dropped = await resolveVersions({ "ms": "^2" }, {
		"known": {
			"left-pad": { "version": "1.0.0", "range": "^1", "dependencies": [] }
		}
	});

	assert.deepEqual(Object.keys(dropped), ["ms"]);

	// A range the version kept by its name doesn't satisfy gets its own, nested under the package that asked. What that
	// version depends on is resolved too, as npm installs it: as eslint's ajv 6 needs uri-js, which nothing else asks for,
	// kept by its name, or nested beside it where the version kept by its name doesn't satisfy it.
	const nested = await resolveVersions({ "ignore": "^7", "isomorphic-git": "^1", "ms": "^2" });

	assert.equal(nested["ignore"].version, "7.0.5");
	assert.deepEqual(nested["isomorphic-git"].nested, { "ignore": "5.3.2", "ms": "2.1.2" });
	assert.equal(nested["ignore"].nested, undefined);
	assert.equal(nested["left-pad"].version, "1.0.0");
	assert.equal(nested["ms"].version, "2.1.3");

	// One it depends on that the package nesting it has another version of is nested under it, by its path there.
	const deeper = await resolveVersions({ "entities": "^7", "eslint-plugin-unicorn": "^78", "parse5": "^7" });

	assert.equal(deeper["entities"].version, "7.0.1");
	assert.deepEqual(deeper["eslint-plugin-unicorn"].nested, {
		"entities": "8.1.0",
		"parse5": "8.1.1",
		"parse5/node_modules/entities": "9.0.0"
	});

	// A package's peer is the copy whoever installs it has, though its range asks for another: two Reacts in a page don't work.
	const peered = await resolveVersions({ "react": "^19", "react-tabs": "^5" });

	assert.equal(peered["react"].version, "19.2.0");
	assert.deepEqual(peered["react-tabs"], { "version": "5.0.0", "range": "^5", "dependencies": ["react"] });

	// One for another OS is left out of a run; one for every OS but another isn't.
	const systems = await resolveVersions({ "unixy": "^1" });

	assert.equal(systems["unixy"].platform, undefined);
	assert.equal(systems["fsevents"].platform, true);

	// A workspace's packages: one from Pages is unpacked into node_modules, one of the repository's linked there, and one
	// from npm only pinned, all kept in .silo/local/versions.json while the repository commits none of its own.
	const root = await fs.promises.mkdtemp("/versions-");
	const files = [`${root}/package.json`, `${root}/packages/hub/package.json`];
	const vscode = vscodeStandIn({
		"workspace": {
			"findFiles": async () => Promise.resolve(files.map((path) => ({ "path": path })))
		},
		"commands": {
			"executeCommand": async () => Promise.resolve(undefined)
		}
	});

	try {
		await fs.promises.mkdir(`${root}/packages/hub`, { "recursive": true });
		await fs.promises.writeFile(files[0], JSON.stringify({
			"dependencies": { "ms": "^2", "@brianjenkins94/util": PAGES, "@brianjenkins94/hub": "file:packages/hub" }
		}));
		await fs.promises.writeFile(files[1], JSON.stringify({ "name": "@brianjenkins94/hub", "version": "1.0.0" }));

		const kept = await syncVersions(vscode, root);

		assert.deepEqual(kept.packages, {
			"@brianjenkins94/hub": {
				"version": "1.0.0",
				"range": "file:packages/hub",
				"link": "packages/hub",
				"dependencies": []
			},
			"@brianjenkins94/util": {
				"version": "1.2.3",
				"range": PAGES,
				"tarball": PAGES,
				"dependencies": ["semver"]
			},
			"ms": { "version": "2.1.3", "range": "^2", "dependencies": [] },
			"semver": { "version": "7.7.3", "range": "^7", "dependencies": [] }
		});
		assert.deepEqual(JSON.parse(await fs.promises.readFile(`${root}/.silo/local/versions.json`, "utf8")), kept);
		assert.equal(await fs.promises.readFile(`${root}/node_modules/@brianjenkins94/util/env.js`, "utf8"), "export const isCI = false;\n");
		assert.equal(await fs.promises.readlink(`${root}/node_modules/@brianjenkins94/hub`), `${root}/packages/hub`);
		assert.equal(fs.existsSync(`${root}/node_modules/ms`), false);
		assert.equal(pinned["ms"], "2.1.3");
	} finally {
		await fs.promises.rm(root, { "recursive": true, "force": true });
	}
}
