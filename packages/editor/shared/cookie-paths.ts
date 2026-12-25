// Run in a server's page before its own scripts: a cookie it sets for a path is kept under each of `servers`, where the
// server's are, as its page isn't at the root of a site of its own.
// (its source goes in a preview's page, so it holds all it uses)
export function installCookiePaths(servers: string[]): void {
	const { get, set } = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");

	Object.defineProperty(document, "cookie", {
		"configurable": true,
		"get": () => get.call(document) as string,
		"set": function(line: string) {
			const [pair, ...said] = String(line).split(";");
			const asked = /^\s*path=(\/.*)$/iu.exec(said.find((each) => /^\s*path=\//iu.test(each)) ?? "")?.[1].trim();
			const folder = location.pathname.slice(servers[0].length, location.pathname.lastIndexOf("/"));
			const path = asked ?? (folder === ""
				? "/"
				: folder);
			const rest = said.filter((each) => !/^\s*(?:path|domain|secure)\b/iu.test(each));

			for (const server of servers) {
				set.call(document, [
					pair,
					...rest,
					` path=${path === "/"
						? server.slice(0, server.lastIndexOf("/") + 1)
						: server + path}`,
					" secure"
				].join(";"));
			}
		}
	});
}
