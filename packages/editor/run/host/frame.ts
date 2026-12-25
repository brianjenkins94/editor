/// <reference types="vite/client" />
import type { ToHost, ToPage } from "./serve";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { configure, InMemory } from "@zenfs/core";
import { nameWorkers } from "../../shared/coverage";
import { sharedMount } from "../../shared/shared-mount";
import { WORKSPACE_BYTES } from "../../shared/workspace-bytes";
import { sharedStores } from "../../npm/stores";
import { level } from "./level";
import { serveRuns } from "./serve";

// What the page starts the host with, and a port: the name of the lock it holds while it lives, and what's in the
// workspace's memory.
export interface Hosting { "lock": string; "memory": Uint8Array<ArrayBuffer> }

const WAITS_MS = 10;

nameWorkers(window);

// The run host in a frame of its own process, with its own copy of the workspace and of /tmp (D-51).
addEventListener("message", function(event: MessageEvent) {
	const { lock, memory } = event.data as Hosting;
	const [port] = event.ports;

	function say(message: ToPage, transfer: Transferable[] = []): void {
		port.postMessage(message, transfer);
	}

	void navigator.locks.request(lock, async function() {
		const buffer = new SharedArrayBuffer(WORKSPACE_BYTES);

		new Uint8Array(buffer).set(memory);

		await configure({
			"mounts": {
				"/": InMemory,
				"/workspace": sharedMount(buffer)
			}
		});
		sharedStores();

		const copy = level(function(message, transfer) {
			say({ "level": message }, transfer);
		}, false, function(path, error) {
			console.error(`[run-host] ${path} couldn't be copied here: ${failureText(error)}`);
		});
		const heard = serveRuns(buffer, copy, say, function() {
			say({ "renewed": true });
		});

		let telling: ReturnType<typeof setTimeout> | undefined;

		// (a file a program was using is kept once it isn't)
		function waits(): void {
			telling = undefined;
			copy.tell();

			if (copy.waits()) {
				telling = setTimeout(waits, WAITS_MS);
			}
		}

		port.onmessage = function({ data }: MessageEvent) {
			const message = data as ToHost;

			if ("level" in message) {
				copy.heard(message.level);

				if (copy.waits()) {
					telling ??= setTimeout(waits, WAITS_MS);
				}
			} else {
				heard(message);
			}
		};

		say({ "up": true });

		// (held until this frame, or its process, is gone)
		await Promise.withResolvers<void>().promise;
	});
}, { "once": true });
