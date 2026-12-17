// A path, as the directory it's given in resolves it.
export function resolvePosix(base: string, path: string): string {
	const combined = path.startsWith("/")
		? path
		: `${base.endsWith("/")
			? base.slice(0, -1)
			: base}/${path}`;
	const stack: string[] = [];

	for (const part of combined.split("/")) {
		if (part === "..") {
			stack.pop();
		} else if (part !== "" && part !== ".") {
			stack.push(part);
		}
	}

	return `/${stack.join("/")}`;
}
