import { execFileSync } from "node:child_process";
import * as url from "node:url";

// (wrangler's own file, not npx, which Windows can't spawn without a shell)
export function wrangler(...args: string[]): string {
	return execFileSync(process.execPath, [url.fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href), ...args], {
		"cwd": url.fileURLToPath(new URL("..", import.meta.url).href),
		"encoding": "utf8",
		"stdio": ["ignore", "pipe", "inherit"]
	});
}

export function databaseOf(env: string): string {
	return env === "production"
		? "editor-api"
		: "editor-api-" + env;
}

// One SQL statement against the environment's D1: its rows.
export function query<Row>(env: string, sql: string): Row[] {
	const output = wrangler("d1", "execute", databaseOf(env), "--env", env, "--remote", "--json", "--command", sql);

	return (JSON.parse(output) as { "results": Row[] }[])[0]?.results ?? [];
}

// A string as an SQL literal: single quotes doubled.
export function literal(text: string): string {
	return "'" + text.replaceAll("'", "''") + "'";
}
