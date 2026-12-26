import type { ResolvedCommandContext } from "just-bash/browser";
import { resolvePosix } from "./paths";

export const isGlob = (arg: string): boolean => /[*?]/u.test(arg);

export function matchesGlob(pattern: string, path: string): boolean {
	const source = pattern.replace(/^\.\//u, "").replaceAll(/\*\*\/|\*\*|[*?.+^${}()|[\]\\]/gu, (token) => ({
		"**/": "(?:[^/]+/)*",
		"**": ".*",
		"*": "[^/]*",
		"?": "[^/]"
	})[token] ?? `\\${token}`);

	return new RegExp(`^${source}$`, "u").test(path);
}

// The files under `dir` that `keep` takes, by their paths from it: packages' and hidden folders' left out.
export async function filesUnder(ctx: ResolvedCommandContext, dir: string, keep: (path: string) => boolean): Promise<string[]> {
	const found: string[] = [];
	const walk = async (relative: string): Promise<void> => {
		const names = await ctx.fs.readdir(resolvePosix(dir, relative || ".")).catch((): string[] => []);

		for (const name of names.toSorted()) {
			const path = relative === ""
				? name
				: `${relative}/${name}`;

			if (name === "node_modules" || name.startsWith(".")) {
				continue;
			}

			const stat = await ctx.fs.stat(resolvePosix(dir, path)).catch(() => undefined);

			if (stat?.isDirectory === true) {
				await walk(path);
			} else if (keep(path)) {
				found.push(path);
			}
		}
	};

	await walk("");

	return found;
}
