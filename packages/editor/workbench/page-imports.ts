import { fs } from "@zenfs/core";
import { pinsOf } from "../run/install";

interface Manifest { "dependencies"?: Record<string, string>; "devDependencies"?: Record<string, string> }

// SOURCE: pre-cut's almostnode frameworks/packages.ts
/** A version esm.sh can serve (a semver range or tag) — not a URL, `file:`, `workspace:`, git … */
export function isRegistrySpec(spec: string): boolean {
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
export function registryUrl(name: string, version: string, subpath: string, deps: string[] = []): string {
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
export function pinnedDependencies(pins: Record<string, { "version": string; "dependencies"?: string[] }>, name: string, version: string): string[] {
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

// Where a page's bare imports load from: each dependency its folder's package.json declares, from esm.sh, at the version
// the editor pinned for the workspace (F-48), or the range it declares where none is pinned. A dependency that isn't
// the registry's (a tarball, file: or git) has none: its imports don't resolve yet.
export function importsOf(workspace: string, folder: string): Record<string, string> {
	let manifest: Manifest;

	try {
		manifest = JSON.parse(fs.readFileSync(`${folder}/package.json`, "utf8")) as Manifest;
	} catch {
		return {};
	}

	const pins = pinsOf(workspace);

	return Object.fromEntries(Object.entries({
		...manifest.devDependencies,
		...manifest.dependencies
	}).filter(([, range]) => isRegistrySpec(range)).flatMap(function([name, range]) {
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
	}));
}
