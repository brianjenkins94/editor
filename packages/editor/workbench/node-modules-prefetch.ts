export function splitPackage(rel: string): { "pkg": string; "sub": string } {
	const parts = rel.split("/");
	const count = parts[0]?.startsWith("@")
		? 2
		: 1;

	return {
		"pkg": parts.slice(0, count).join("/"),
		"sub": parts.slice(count).join("/")
	};
}

export function normalized(path: string): string {
	const parts: string[] = [];

	for (const part of path.split("/")) {
		if (part === "..") {
			parts.pop();
		} else if (part !== "" && part !== ".") {
			parts.push(part);
		}
	}

	return "/" + parts.join("/");
}
