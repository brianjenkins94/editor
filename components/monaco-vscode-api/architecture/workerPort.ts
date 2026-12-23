/// <reference lib="webworker" />
/**
 * Core's port into a worker it boots (workerBootstrap.worker.ts): posted as the worker's first message — the parent
 * recognizes it that way (probes.ts) — and shared by what core runs there: the architecture probe's reports
 * (probe.worker.ts) and the workspace runtime's links (runtime.worker.ts). One port, because the parent takes a
 * worker's first port as core's and any other as the worker's own (the extension host's is VS Code's RPC).
 */
import type { ProbeMessage, TypeServerFiles, TypeServerFilesAnswer } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

const channel = new MessageChannel();

self.postMessage(channel.port2, [channel.port2]);

/** Send `messages` to core. */
export function toCore(messages: ProbeMessage[], transfer: Transferable[] = []): void {
	channel.port1.postMessage(messages, transfer);
}

const asked = new Map<string, (files: TypeServerFiles | undefined) => void>();

channel.port1.onmessage = ({ data }: MessageEvent<TypeServerFilesAnswer>) => {
	asked.get(data.id)?.(data.files);
	asked.delete(data.id);
};

/** What TypeScript's server, about to start, reads files through (the page's `typeServerFiles`). */
export async function typeServerFiles(): Promise<TypeServerFiles | undefined> {
	return new Promise((resolve) => {
		const id = crypto.randomUUID();

		asked.set(id, resolve);
		toCore([{ "type": "type-server-files", "id": id }]);
	});
}
