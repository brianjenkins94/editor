import * as path from "node:path";
import { isCI } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { build, mergeConfig } from "vite";
import { bundles, componentDist, config, extensionBundle, root } from "./vite";

const out = path.join(root, "../../docs");
const component = "@brianjenkins94/monaco-vscode-api/main";

await build(mergeConfig(config, {
	"build": {
		"outDir": out,
		"emptyOutDir": true,
		"sourcemap": isCI
			? process.env["SOURCE_MAPS"] === "hidden" && "hidden"
			: true,
		"rolldownOptions": {
			"input": {
				"index": path.join(root, "index.html"),
				"host": path.join(root, "__vscode__", "host.html")
			},
			"external": [component],
			"output": {
				"paths": { [component]: "../__vscode__/main.js" }
			}
		}
	}
}));

await fs.copyFile(path.join(out, "index.html"), path.join(out, "404.html"));

await fs.cp(componentDist, path.join(out, "__vscode__"), { "recursive": true });

for (const name of fs.readdirSync(path.join(root, "extensions"))) {
	await fs.mkdir(path.join(out, "extensions", name), { "recursive": true });
	for (const file of Object.keys(bundles).filter((file) => fs.existsSync(path.join(root, "extensions", name, file + ".ts")))) {
		await fs.writeFile(path.join(out, "extensions", name, file + ".js"), await extensionBundle(name, file as keyof typeof bundles));
	}
}
