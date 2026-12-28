/// <reference types="vite/client" />
import type typescript from "typescript";
import typescriptURL from "typescript/lib/typescript.js?url";

let loaded: typeof typescript | undefined;

function load(): typeof typescript {
	const request = new XMLHttpRequest();

	request.open("GET", new URL(typescriptURL, import.meta.url), false);
	request.send();

	if (request.status !== 200) {
		throw new Error(`Unable to load TypeScript: ${String(request.status)}.`);
	}

	const module = { "exports": {} as typeof typescript };

	// (with no `require`, as it takes a browser)
	// eslint-disable-next-line no-new-func, ts/no-implied-eval -- its file is a script, not a module, and this can't wait for an import
	new Function("module", "require", request.responseText)(module);

	return module.exports;
}

// TypeScript in a worker that seldom compiles: a thread of a run's, whose packages the run has mostly compiled already
// (build.ts gives it this in place of `typescript`). It's 18 MB a worker, so it's loaded as something is first asked of it,
// which can't wait on a promise, as a require can't.
export default new Proxy({} as typeof typescript, {
	"get": function(_target, name) {
		loaded ??= load();

		return Reflect.get(loaded, name);
	}
});
