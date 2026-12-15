// vite, as a vite.config.ts imports it in a run: what the editor's dev server takes from a config is its plugins' modules
// (F-54). The server runs the config with the import it can't place, and the plugins answer with that module's code.

interface Hook { "handler": (...args: unknown[]) => unknown }

interface Plugin { "resolveId"?: Hook["handler"] | Hook; "load"?: Hook["handler"] | Hook }

type One = Plugin | false | null | undefined | Nested[];

type Nested = One | Promise<One>;

interface Config { "plugins"?: Nested }

const asked = process.env["EDITOR_VITE_IMPORT"];

async function flat(nested: Nested): Promise<Plugin[]> {
	const each = await nested;

	if (Array.isArray(each)) {
		return (await Promise.all(each.map(flat))).flat();
	}

	return each === undefined || each === null || each === false
		? []
		: [each];
}

// What the first plugin that answers gives.
async function first(plugins: Plugin[], name: keyof Plugin, args: unknown[]): Promise<unknown> {
	for (const plugin of plugins) {
		const hook = plugin[name];
		const given = await (typeof hook === "object"
			? hook.handler
			: hook)?.apply({}, args);

		if (given !== undefined && given !== null && given !== false) {
			return given;
		}
	}

	return undefined;
}

async function moduleOf(config: Config, specifier: string): Promise<string | undefined> {
	const plugins = await flat(config.plugins);
	const resolved = await first(plugins, "resolveId", [specifier, undefined, {}]) as string | { "id": string } | undefined;

	if (resolved === undefined) {
		return undefined;
	}

	const loaded = await first(plugins, "load", [
		typeof resolved === "string"
			? resolved
			: resolved.id
	]) as string | { "code": string } | undefined;

	return typeof loaded === "object"
		? loaded.code
		: loaded;
}

export function defineConfig(config: Config | (() => unknown)): unknown {
	if (asked !== undefined) {
		if (typeof config === "function") {
			throw new Error("Not yet implemented.");
		}

		void moduleOf(config, asked).then((code) => ({ "code": code }), (error: unknown) => ({ "error": String(error) })).then(function(answer) {
			process.stdout.write(`\0vite ${JSON.stringify(answer)}\n`);
		});
	}

	return config;
}
