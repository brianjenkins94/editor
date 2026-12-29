import { inlineTests } from "@brianjenkins94/util/vite/plugins/inlineTests";
import { defineConfig } from "vite";

// One CommonJS file, `vscode` its host's: VS Code runs a web extension's `browser` file as CommonJS,
// which can't hold what editor-api's modules await in their own tests, so those are left out.
export default defineConfig({
	"plugins": [inlineTests()],
	"build": {
		"target": "esnext",
		"minify": false,
		"lib": {
			"entry": "src/extension.ts",
			"formats": ["cjs"],
			"fileName": () => "extension.cjs"
		},
		"rolldownOptions": {
			"external": ["vscode"],
			// (util/env, which only the tests use, reads Node's process as it loads, and an extension here has none)
			"treeshake": { "moduleSideEffects": false }
		}
	}
});
