/**
 * worker_threads shim - Worker threads API
 * Stub implementation for browser environment
 */

import { EventEmitter } from "node:events";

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

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and a worker in the editor never runs */
	public postMessage(value: unknown, transferList?: unknown[]): void {
    // No-op
	}

	public terminate(): Promise<number> {
		return Promise.resolve(0);
	}

	public ref(): void {
		// (a worker in the editor never runs, so nothing keeps the event loop alive)
	}

	public unref(): void {
		// (a worker in the editor never runs, so nothing keeps the event loop alive)
	}

	public getHeapSnapshot(): Promise<unknown> {
		return Promise.resolve({});
	}
	/* eslint-enable ts/class-methods-use-this */
}

export class MessagePort extends EventEmitter {
	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and a port in the editor has no other end */
	public postMessage(value: unknown, transferList?: unknown[]): void {
    // No-op
	}

	public start(): void {
		// (a port in the editor has no other end, so no messages come to start)
	}

	public close(): void {
		// (a port in the editor has no other end, so there's nothing to close)
	}

	public ref(): void {
		// (a port in the editor has no other end, so nothing keeps the event loop alive)
	}

	public unref(): void {
		// (a port in the editor has no other end, so nothing keeps the event loop alive)
	}
	/* eslint-enable ts/class-methods-use-this */
}

export class MessageChannel {
	public port1 = new MessagePort();
	public port2 = new MessagePort();
}

export class BroadcastChannel extends EventEmitter {
	public name: string;

	public constructor(name: string) {
		super();
		this.name = name;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and the editor runs on one thread, so there's no one to broadcast to */
	public postMessage(message: unknown): void {
    // No-op in single-threaded environment
	}

	public close(): void {
		// (the editor runs on one thread, so there's no channel to close)
	}
	/* eslint-enable ts/class-methods-use-this */

	public ref(): this {
		return this;
	}

	public unref(): this {
		return this;
	}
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
