import type { CommandHost, Handler } from "../../catalog";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { COMPONENTS, hasComponentPage } from "@brianjenkins94/util/vite/plugins/componentPages";
import { EVAL_DIR } from "../../../../shared/evaluated";
import { fromPackage } from "../npm/npm";
import { serveUntilStopped } from "../vite/vite";

// What lib's util-dev gives Vite, for the editor's own.
const CONFIG = `import { componentPages } from "@brianjenkins94/util/vite/plugins/componentPages";
import { defineConfig } from "vite";

export default defineConfig({ "plugins": [componentPages()] });
`;

// The page that's a folder's, as lib's devTarget has it: components are served from their repository's root, wherever in them
// it's run, so each is at the address it's published at, and any other folder with a page of its own from itself.
function targetOf(cwd: string): { "root": string; "page"?: string } | undefined {
	const at = [cwd, path.join(cwd, COMPONENTS)].find((folder) => hasComponentPage(folder));
	const components = [at, path.dirname(at ?? "")].find((folder) => path.basename(folder ?? "") === COMPONENTS);

	if (at === undefined || components === undefined) {
		return fs.existsSync(path.join(cwd, "index.html"))
			? { "root": cwd }
			: undefined;
	}

	const root = path.dirname(components);

	return { "root": root, "page": path.relative(root, at) + "/index.html" };
}

export function create(host: CommandHost): Handler {
	return async function(config, ctx) {
		const target = targetOf(ctx.cwd);
		const port = config.get("port") as string;

		if (target === undefined) {
			return fromPackage("util-dev", host.session, "util-dev", port === ""
				? []
				: ["--port", port], ctx);
		}

		if (target.page === undefined) {
			return serveUntilStopped(host, ctx, "util-dev", target.root);
		}

		const file = `${EVAL_DIR}/util-dev.vite.config.mjs`;

		await ctx.fs.mkdir(EVAL_DIR, { "recursive": true });
		await ctx.fs.writeFile(file, CONFIG);

		return serveUntilStopped(host, ctx, "util-dev", target.root, { "config": file, "page": target.page });
	};
}
