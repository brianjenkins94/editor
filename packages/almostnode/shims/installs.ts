import type * as disk from "node:fs";

// A package a program looks for under a node_modules by its path, which a run's host installs when it's first needed
// (the runtime's install option), as one required is: rolldown looks for the package a tsconfig.json extends so, and a
// build finds a package by walking up to a node_modules (D-39). Each is asked for once.
let install: ((name: string, fromDir: string) => boolean) | undefined;
const asked = new Set<string>();

export function setInstall(given: typeof install): void {
	install = given;
}

export function installed(path: string): boolean {
	const at = path.lastIndexOf("/node_modules/");

	if (install === undefined || at === -1) {
		return false;
	}

	const parts = path.slice(at + "/node_modules/".length).split("/");
	const name = parts[0].startsWith("@")
		? parts.slice(0, 2).join("/")
		: parts[0];

	if (name === "" || asked.has(name)) {
		return false;
	}

	asked.add(name);

	return install(name, path.slice(0, at) || "/");
}

// A call on a path, made again once what it didn't find is installed.
export function installing<T extends (path: disk.PathLike, ...rest: never[]) => unknown>(call: T): T {
	return function retried(path: disk.PathLike, ...rest: never[]) {
		try {
			return call(path, ...rest);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT" && installed(String(path))) {
				return retried(path, ...rest);
			}

			throw error;
		}
	} as T;
}

// The disk as a program reads it: what it looks for under a node_modules is installed as it first looks.
export function installingDisk(files: typeof disk): typeof disk {
	return {
		...files,
		"existsSync": (path: disk.PathLike) => files.existsSync(path) || (installed(String(path)) && files.existsSync(path)),
		"statSync": installing(files.statSync),
		"lstatSync": installing(files.lstatSync),
		"readFileSync": installing(files.readFileSync),
		"readdirSync": installing(files.readdirSync),
		"accessSync": installing(files.accessSync)
	};
}
