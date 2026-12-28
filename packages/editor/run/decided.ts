import type { Hub } from "@brianjenkins94/hub";
import type { Gate } from "./gate";
import type { Underway } from "./underway";
import { settledReach } from "@brianjenkins94/util/silo/evidence";
import { fs } from "@zenfs/core";
import { gatedChildProcess, gatedFetch, gatedFs, gatedWasiFiles, gatedWebSocket, packageGate, refusing } from "./gate";
import { followingRedirects, tabLoopback } from "./tab-servers";

type Files = Record<string, unknown>;
type Net = Pick<typeof globalThis, "fetch" | "WebSocket">;

interface Package { "gate": Gate; "modules": Map<string, unknown>; "globals"?: Net }

// What a realm that runs a program's code has to reach the world with: a run's worker, or a thread of its.
interface Reaching {
	"gate": Gate;
	"hub": Hub;
	"tabbed": Promise<string | undefined>;
	"underway": Underway;
	// (the browser's own, under the gate)
	"fetch": typeof fetch;
	"WebSocket": typeof WebSocket;
	"almostnode": Pick<typeof import("almostnode/runtime"), "answeringAs" | "clientWith" | "loopback" | "loopbackWebSocket" | "wasiFiles" | "wasiOver">;
	"baseline": ReturnType<typeof import("../npm/install").baselineOf>;
	"directory": () => string;
	// (the fs the program's own calls are made on, if they're told from its packages')
	"files"?: (loaded: Files) => Files;
}

// (each with its default export the same, as an import of it takes)
function replaced(loaded: object, given: object): object {
	const wrapped = { ...loaded, ...given };

	return "default" in loaded
		? { ...wrapped, "default": wrapped }
		: wrapped;
}

// What the program and its packages share, the global object and process, says nothing of who calls through it, so what's
// reached by it is decided as the program's own is: a package's globalThis.fetch, or its process.getBuiltinModule("fs").
export function decideShared({ program }: Pick<ReturnType<typeof decidedWorld>, "program">, process: { "getBuiltinModule"?: (id: string) => unknown }): void {
	const { getBuiltinModule } = process;

	Object.assign(globalThis, { "fetch": program.fetch, "WebSocket": program.WebSocket });
	process.getBuiltinModule = function(id) {
		const loaded = getBuiltinModule(id);

		return loaded === undefined
			? undefined
			: program.module(id, loaded);
	};
}

// What a program's code imports and calls that reaches the world, each call decided as it's made (F-58): the program's own
// by the policy, and a package's by its baseline too (D-36).
export function decidedWorld({ gate, hub, tabbed, underway, "fetch": reach, "WebSocket": Sockets, almostnode, baseline, directory, files = (loaded) => loaded }: Reaching): {
	"program": Net & { "module": (specifier: string, loaded: unknown) => unknown };
	"ofPackage": { "module": (id: string, from: string, loaded: unknown) => unknown; "globals": (from: string) => Net | undefined };
} {
	const { answeringAs, clientWith, loopback, loopbackWebSocket, wasiFiles, wasiOver } = almostnode;
	const modules = new Map<string, unknown>();
	const packages = new Map<string, Package>();
	// (what it asks at localhost: a server of its own answers first, then another run's in this tab, and what neither has is
	// the world's, which the policy decides)
	const near = (by: Gate): typeof fetch => loopback(tabLoopback(hub, tabbed, gatedFetch(reach, by), gatedFetch(reach, refusing(by))));
	const socketsOf = (by: Gate): typeof WebSocket => loopbackWebSocket(gatedWebSocket(underway.sockets(Sockets), by));
	const netOf = (by: Gate): Net => ({ "fetch": underway.fetch(followingRedirects(near(by))), "WebSocket": socketsOf(by) });

	function decided(id: string, loaded: unknown, by: Gate, own: (loaded: Files) => Files): unknown {
		switch (id) {
			// (node:http and node:https as the shim has them, a request sent through the gate, D-45)
			case "http":
			case "https":
				return replaced(loaded as object, clientWith(underway.fetch(near(by)), id, socketsOf(by)));

			case "child_process":
				return gatedChildProcess(loaded as Files, by, answeringAs);

			case "wasi":
				return replaced(loaded as object, wasiOver(gatedWasiFiles(wasiFiles, by)));

			case "fs":
				return gatedFs(own(loaded as Files), directory, by);

			case "fs/promises":
				return gatedFs(own(loaded as Files), directory, by, "fsPromises", true);

			default:
				return undefined;
		}
	}

	function once(known: Map<string, unknown>, id: string, make: () => unknown): unknown {
		if (!known.has(id)) {
			known.set(id, make());
		}

		return known.get(id);
	}

	function programModule(specifier: string, loaded: unknown): unknown {
		const id = specifier.replace(/^node:/u, "");

		return once(modules, id, () => (id === "module"
			// (a require the program makes for itself takes what it requires through the gate too)
			? decidedRequires(loaded as typeof import("node:module"))
			: decided(id, loaded, gate, files))) ?? loaded;
	}

	function decidedRequires(loaded: typeof import("node:module")): typeof import("node:module") {
		return new Proxy(loaded, {
			"get": function(target, key) {
				if (key === "createRequire") {
					return function(from: string | URL) {
						const required = target.createRequire(from);

						return Object.assign((specifier: string) => programModule(specifier, required(specifier)), required);
					};
				}

				return Reflect.get(target, key, target);
			}
		});
	}

	// (a package is the folder in node_modules its module is in, by its name and version, with what its baseline knows it to
	// do if the baseline is of this version. A folder a tool keeps files of its own in there, as Vite does a config it bundled,
	// is a package nothing is known of: what it does is asked about)
	function packageOf(from: string): Package | undefined {
		const at = from.lastIndexOf("/node_modules/");

		if (at === -1) {
			return undefined;
		}

		const [first, second] = from.slice(at + "/node_modules/".length).split("/");
		const dir = from.slice(0, at) + "/node_modules/" + (first.startsWith("@")
			? `${first}/${second}`
			: first);
		let known = packages.get(dir);

		if (known === undefined) {
			const { name, version } = (first.startsWith(".")
				? { "name": first, "version": "" }
				: JSON.parse(fs.readFileSync(`${dir}/package.json`, "utf8"))) as { "name": string; "version": string };

			known = {
				"gate": packageGate(gate, `${name}@${version}`, baseline.packages?.[name]?.version === version
					? settledReach(baseline, name)
					: undefined),
				"modules": new Map()
			};
			packages.set(dir, known);
		}

		return known;
	}

	return {
		"program": { ...netOf(gate), "module": programModule },
		"ofPackage": {
			"module": function(id, from, loaded) {
				const own = packageOf(from);

				return own === undefined
					? undefined
					: once(own.modules, id, () => decided(id, loaded, own.gate, (each) => each));
			},
			"globals": function(from) {
				const own = packageOf(from);

				if (own !== undefined) {
					own.globals ??= netOf(own.gate);
				}

				return own?.globals;
			}
		}
	};
}
