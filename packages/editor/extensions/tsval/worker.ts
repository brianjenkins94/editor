import type { WorkerEvent } from "./debug-adapter";
import { interpret } from "@brianjenkins94/tsval";

function send(event: WorkerEvent): void {
	postMessage(event);
}

globalThis.addEventListener("message", function(event: MessageEvent<{ "source": string }>) {
	const print = (...values: unknown[]) => {
		send({ "type": "output", "text": values.map(String).join(" ") + "\n" });
	};

	interpret(event.data.source, {
		"globals": {
			"console": { "log": print }
		}
	});
	send({ "type": "terminated" });
});
