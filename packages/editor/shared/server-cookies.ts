import { isEntry } from "@brianjenkins94/util/env";

// A cookie a server's answer sets (F-98), at a path on the server; one that has expired takes it away.
export interface ServerCookie {
	"name": string;
	"value": string;
	"path": string;
	"expires"?: number;
	"httpOnly": boolean;
	"sameSite": "lax" | "none" | "strict";
}

// What a Set-Cookie says, in answer to `asked`, a path on the server: none for one the browser wouldn't take.
export function cookieOf(line: string, asked: string, now = Date.now()): ServerCookie | undefined {
	const [pair, ...said] = line.split(";").map((part) => part.trim());
	const equals = pair.indexOf("=");

	if (equals < 1) {
		return undefined;
	}

	const attributes = new Map(said.map(function(each) {
		const [name, ...value] = each.split("=");

		return [name.toLowerCase(), value.join("=")];
	}));
	const path = attributes.get("path");
	const age = Number(attributes.get("max-age") || NaN);
	const expires = Number.isNaN(age)
		? Date.parse(attributes.get("expires"))
		: now + age * 1000;
	const sameSite = attributes.get("samesite")?.toLowerCase();

	return {
		"name": pair.slice(0, equals),
		"value": pair.slice(equals + 1),
		// (one the server didn't say is the folder of what was asked for, as the browser takes it)
		"path": path?.startsWith("/") === true
			? path
			: asked.slice(0, asked.lastIndexOf("/")) || "/",
		...Number.isNaN(expires)
			? {}
			: { "expires": expires },
		"httpOnly": attributes.has("httponly"),
		"sameSite": sameSite === "none" || sameSite === "strict"
			? sameSite
			: "lax"
	};
}

// Where one is kept, under where its server is (`…/<tab>/<port>`): one for the whole server is for every server of the tab,
// as the ports of localhost share theirs.
export function cookiePath(server: string, path: string): string {
	return path === "/"
		? server.slice(0, server.lastIndexOf("/") + 1)
		: server + path;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const cookie = { "name": "sid", "value": "a=b", "path": "/", "httpOnly": false, "sameSite": "lax" };

	assert.deepEqual(cookieOf("sid=a=b; HttpOnly; Path=/; Domain=localhost", "/sign-in"), { ...cookie, "httpOnly": true });
	assert.deepEqual(cookieOf("sid=a=b; path=/api; SameSite=Strict", "/sign-in"), { ...cookie, "path": "/api", "sameSite": "strict" });
	assert.deepEqual(cookieOf("sid=a=b", "/app/home"), { ...cookie, "path": "/app" });
	assert.deepEqual(cookieOf("sid=a=b", "/home"), cookie);

	// Max-Age wins over Expires.
	assert.deepEqual(cookieOf("sid=a=b; Max-Age=2; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "/", 1000), { ...cookie, "expires": 3000 });
	assert.deepEqual(cookieOf("sid=a=b; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "/"), { ...cookie, "expires": 0 });
	assert.equal(cookieOf("nothing", "/"), undefined);

	assert.equal(cookiePath("/__virtual__/tab-1/3000", "/"), "/__virtual__/tab-1/");
	assert.equal(cookiePath("/__virtual__/tab-1/3000", "/api"), "/__virtual__/tab-1/3000/api");
}
