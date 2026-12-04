/**
 * worker_threads shim - Worker threads API
 * Stub implementation for browser environment
 */

import { EventEmitter } from "./events";

export const isMainThread = true;
export const parentPort = null;
export const workerData = null;
export const threadId = 0;

export class Worker extends EventEmitter {
	public threadId = 0;
	public resourceLimits = {};

	public constructor(filename: string, options?: { "workerData"?: unknown }) {
		super();
		console.warn("Worker threads are not fully supported in browser environment");
	}

	public postMessage(value: unknown, transferList?: unknown[]): void {
    // No-op
	}

	public terminate(): Promise<number> {
		return Promise.resolve(0);
	}

	public ref(): void {}
	public unref(): void {}

	public getHeapSnapshot(): Promise<unknown> {
		return Promise.resolve({});
	}
}

export class MessageChannel {
	public port1 = new MessagePort();
	public port2 = new MessagePort();
}

export class MessagePort extends EventEmitter {
	public postMessage(value: unknown, transferList?: unknown[]): void {
    // No-op
	}

	public start(): void {}
	public close(): void {}
	public ref(): void {}
	public unref(): void {}
}

export class BroadcastChannel extends EventEmitter {
	public name: string;

	public constructor(name: string) {
		super();
		this.name = name;
	}

	public postMessage(message: unknown): void {
    // No-op in single-threaded environment
	}

	public close(): void {}
	public ref(): void {}
	public unref(): void {}
}

export function moveMessagePortToContext(
	port: MessagePort,
	contextifiedSandbox: unknown
): MessagePort {
	return port;
}

export function receiveMessageOnPort(port: MessagePort): { "message": unknown } | undefined {
	return undefined;
}

export const SHARE_ENV = Symbol.for("nodejs.worker_threads.SHARE_ENV");

export function markAsUntransferable(object: unknown): void {
  // No-op
}

export function getEnvironmentData(key: unknown): unknown {
	return undefined;
}

export function setEnvironmentData(key: unknown, value: unknown): void {
  // No-op
}

export default {
	"isMainThread": isMainThread,
	"parentPort": parentPort,
	"workerData": workerData,
	"threadId": threadId,
	"Worker": Worker,
	"MessageChannel": MessageChannel,
	"MessagePort": MessagePort,
	"BroadcastChannel": BroadcastChannel,
	"moveMessagePortToContext": moveMessagePortToContext,
	"receiveMessageOnPort": receiveMessageOnPort,
	"SHARE_ENV": SHARE_ENV,
	"markAsUntransferable": markAsUntransferable,
	"getEnvironmentData": getEnvironmentData,
	"setEnvironmentData": setEnvironmentData
};
