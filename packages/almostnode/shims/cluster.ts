/**
 * cluster shim - Clustering is not available in browser
 */

import { EventEmitter } from "./events";

export const isMaster = true;
export const isPrimary = true;
export const isWorker = false;

export class Worker extends EventEmitter {
	public id = 0;
	public process = null;
	public send(_message: unknown, _callback?: (error: Error | null) => void): boolean {
		return false;
	}

	public kill(_signal?: string): void {}
	public disconnect(): void {}
	public isDead(): boolean { return false; }
	public isConnected(): boolean { return false; }
}

export const worker: Worker | null = null;
export const workers: Record<number, Worker> = {};

export function fork(_env?: object): Worker {
	return new Worker();
}

export function disconnect(_callback?: () => void): void {
	if (_callback) { setTimeout(_callback, 0); }
}

export const settings = {};
export const SCHED_NONE = 1;
export const SCHED_RR = 2;
export const schedulingPolicy = SCHED_RR;

export function setupMaster(_settings?: object): void {}
export function setupPrimary(_settings?: object): void {}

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
