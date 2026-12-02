import { createServer, mergeConfig } from "vite";
import { config } from "./vite";

const server = await createServer(mergeConfig(config, {
	"server": process.env["PORT"] === undefined
		? {}
		: {
				"port": Number(process.env["PORT"]),
				"strictPort": true
			}
}));

await server.listen();

server.printUrls();
