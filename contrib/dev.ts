import type { AddressInfo } from "node:net";
import * as http from "node:http";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";

const TYPES = { "/package.json": "application/json", "/dist/extension.cjs": "text/javascript" };

// The extension as it's built, on this machine. The editor takes one over http only from here, and listens at /__changes to
// load again when it's told to.
export async function serveExtension(port: number) {
	const listening = new Set<http.ServerResponse>();
	const server = http.createServer(function(request, response) {
		const { pathname } = new URL(request.url, "http://localhost");

		response.setHeader("access-control-allow-origin", "*");
		response.setHeader("cache-control", "no-cache");

		if (pathname === "/__changes") {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(": listening\n\n");
			listening.add(response);
			request.on("close", () => listening.delete(response));
		} else if (TYPES[pathname] !== undefined && fs.existsSync(new URL(`.${pathname}`, import.meta.url))) {
			response.writeHead(200, { "content-type": TYPES[pathname] });
			response.end(fs.readFileSync(new URL(`.${pathname}`, import.meta.url)));
		} else {
			response.writeHead(404);
			response.end();
		}
	});

	await new Promise<void>(function(resolve, reject) {
		server.once("error", reject);
		server.listen(port, "localhost", resolve);
	});

	// (0 is any that's free)
	const { port: given } = server.address() as AddressInfo;

	return {
		"address": `http://localhost:${given}/`,
		"changed": function() {
			for (const response of listening) {
				response.write("event: change\ndata: \n\n");
			}
		},
		"close": function() {
			server.close();
			server.closeAllConnections();
		}
	};
}

if (isEntry(import.meta)) {
	const { build } = await import("vite");
	const { address, changed } = await serveExtension(Number(process.env["PORT"] ?? 5191));
	const watcher = await build({ "root": import.meta.dirname, "build": { "watch": {} } });

	if ("on" in watcher) {
		watcher.on("event", function({ code }) {
			if (code === "END") {
				changed();
			}
		});
	}

	console.log(`${process.env["EDITOR_URL"] ?? "https://brianjenkins94.github.io/editor/"}?extension=${encodeURIComponent(address)}`);
}
