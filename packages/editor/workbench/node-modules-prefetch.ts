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
