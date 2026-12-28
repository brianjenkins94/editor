import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";

const REPOSITORY = url.fileURLToPath(new URL("../../../", import.meta.url));

// What a build was made from: each file of ours, by its path in the repository, and its text hashed, whichever way its
// lines end. Not the packages it takes, whose versions float.
export type MadeFrom = Record<string, string>;

function hashOf(file: string): string | undefined {
	try {
		return createHash("sha1").update(fs.readFileSync(file).replaceAll("\r\n", "\n")).digest("hex").slice(0, 12);
	} catch {
		return undefined;
	}
}

export function madeFrom(files: Iterable<string>, root = REPOSITORY): MadeFrom {
	return Object.fromEntries([...new Set(files)]
		.filter((file) => path.isAbsolute(file) && !/[\\/]node_modules[\\/]/u.test(file))
		.map((file): [string, string | undefined] => [path.relative(root, file).split(path.sep).join("/"), hashOf(file)])
		.filter(([file, hash]) => hash !== undefined && !file.startsWith("../"))
		.toSorted(([one], [other]) => one.localeCompare(other)));
}

// Whether the files here are what it was made from.
export const isMadeFrom = (made: MadeFrom, root = REPOSITORY): boolean => Object.keys(made).length > 0 && Object.entries(made).every(([file, hash]) => hashOf(path.join(root, file)) === hash);

export const filesOf = (made: MadeFrom, root = REPOSITORY): string[] => Object.keys(made).map((file) => path.join(root, file));

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const root = await fs.mkdtemp(path.join((await import("node:os")).tmpdir(), "made-from-"));
	const file = path.join(root, "packages", "run.ts");

	try {
		fs.mkdirSync(path.join(root, "packages", "node_modules", "ms"), { "recursive": true });
		fs.writeFileSync(file, "export const run = 1;\r\n");
		fs.writeFileSync(path.join(root, "packages", "node_modules", "ms", "index.js"), "module.exports = 1;\n");

		const made = madeFrom([file, path.join(root, "packages", "node_modules", "ms", "index.js"), "\0virtual"], root);

		// Another checkout of the same files is what it was made from, whichever way git ends its lines, and no longer once
		// one changes.
		assert.deepEqual(Object.keys(made), ["packages/run.ts"]);
		fs.writeFileSync(file, "export const run = 1;\n");
		assert.equal(isMadeFrom(made, root), true);
		fs.writeFileSync(file, "export const run = 2;\n");
		assert.equal(isMadeFrom(made, root), false);
		assert.equal(isMadeFrom({}, root), false);
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
