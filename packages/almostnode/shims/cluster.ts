/**
 * cluster shim - Clustering is not available in browser
 */

import { EventEmitter } from "node:events";

export const isMaster = true;
export const isPrimary = true;
export const isWorker = false;

/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
export class Worker extends EventEmitter {
	public id = 0;
	public process = null;
	public send(_message: unknown, _callback?: (error: Error | null) => void): boolean {
		return false;
	}

	public kill(_signal?: string): void {
		// (there are no worker processes in the editor, so there's nothing to kill)
	}

	public disconnect(): void {
		// (there are no worker processes in the editor, so there's nothing to disconnect)
	}

	public isDead(): boolean {
		return false;
	}

	public isConnected(): boolean {
		return false;
	}
}
/* eslint-enable ts/class-methods-use-this */

export const worker: Worker | null = null;
export const workers: Record<number, Worker> = {};

export function fork(_env?: object): Worker {
	return new Worker();
}

export function disconnect(_callback?: () => void): void {
	if (_callback) {
		setTimeout(_callback, 0);
	}
}

export const settings = {};
export const SCHED_NONE = 1;
export const SCHED_RR = 2;
export const schedulingPolicy = SCHED_RR;

export function setupMaster(_settings?: object): void {
	// (there's no cluster in the editor, so there's nothing to set up)
}

export function setupPrimary(_settings?: object): void {
	// (there's no cluster in the editor, so there's nothing to set up)
}

const clusterEmitter = new EventEmitter();

export const on = clusterEmitter.on.bind(clusterEmitter);
export const once = clusterEmitter.once.bind(clusterEmitter);
export const emit = clusterEmitter.emit.bind(clusterEmitter);
export const removeListener = clusterEmitter.removeListener.bind(clusterEmitter);

export default {
	"isMaster": isMaster,
	"isPrimary": isPrimary,
	"isWorker": isWorker,
	"Worker": Worker,
	"worker": worker,
	"workers": workers,
	"fork": fork,
	"disconnect": disconnect,
	"settings": settings,
	"SCHED_NONE": SCHED_NONE,
	"SCHED_RR": SCHED_RR,
	"schedulingPolicy": schedulingPolicy,
	"setupMaster": setupMaster,
	"setupPrimary": setupPrimary,
	"on": on,
	"once": once,
	"emit": emit,
	"removeListener": removeListener
};
