/**
 * Node.js module shim
 * Provides basic module system functionality
 */

export function createRequire(filename: string): (id: string) => unknown {
  // Return a require function that can be used by modules
	return function require(id: string): unknown {
		throw new Error(`Cannot find module '${id}' from '${filename}'`);
	};
}

export const builtinModules = [
	"assert",
	"buffer",
	"child_process",
	"cluster",
	"console",
	"constants",
	"crypto",
	"dgram",
	"dns",
	"domain",
	"events",
	"fs",
	"http",
	"https",
	"module",
	"net",
	"os",
	"path",
	"perf_hooks",
	"process",
	"punycode",
	"querystring",
	"readline",
	"repl",
	"stream",
	"string_decoder",
	"sys",
	"timers",
	"tls",
	"tty",
	"url",
	"util",
	"v8",
	"vm",
	"worker_threads",
	"zlib"
];

export function isBuiltin(moduleName: string): boolean {
  // Strip node: prefix if present
	const name = moduleName.startsWith("node:")
		? moduleName.slice(5)
		: moduleName;

	return builtinModules.includes(name);
}

export const _cache: Record<string, unknown> = {};
/* eslint-disable ts/naming-convention -- Node's own names. */
export const _extensions: Record<string, unknown> = {
	".js": () => {
		// (the runtime loads modules itself, not through these)
	},
	".json": () => {
		// (the runtime loads modules itself, not through these)
	},
	".node": () => {
		// (the runtime loads modules itself, not through these)
	}
};
/* eslint-enable ts/naming-convention */
export const _pathCache: Record<string, string> = {};

export function syncBuiltinESMExports(): void {
  // No-op in browser
}

export const Module = {
	"createRequire": createRequire,
	"builtinModules": builtinModules,
	"isBuiltin": isBuiltin,
	"_cache": _cache,
	"_extensions": _extensions,
	"_pathCache": _pathCache,
	"syncBuiltinESMExports": syncBuiltinESMExports
};

export default Module;
