/**
 * Node.js EventEmitter shim
 * Basic event emitter implementation for browser environment
 */

// eslint-disable-next-line ts/no-explicit-any -- a listener takes whatever its event passes, so its parameters can be any type
export type EventListener = (...args: any[]) => void;

// Symbol for storing events on arbitrary objects (like Express app function)
const kEvents = Symbol("events");
const kMaxListeners = Symbol("maxListeners");

interface EventStorage {
	[kEvents]?: Map<string, EventListener[]>;
	[kMaxListeners]?: number;
}

function getEvents(emitter: EventStorage): Map<string, EventListener[]> {
	if (!emitter[kEvents]) {
		emitter[kEvents] = new Map();
	}

	return emitter[kEvents];
}

export class EventEmitter {
	public [kEvents]?: Map<string, EventListener[]>;
	public [kMaxListeners]?: number;

	// Static methods for compatibility
	public static listenerCount(emitter: EventEmitter, event: string): number {
		return emitter.listenerCount(event);
	}

	public on(event: string, listener: EventListener): this {
		return this.addListener(event, listener);
	}

	public addListener(event: string, listener: EventListener): this {
		const events = getEvents(this);

		if (!events.has(event)) {
			events.set(event, []);
		}

		events.get(event).push(listener);

		return this;
	}

	public once(event: string, listener: EventListener): this {
		const onceWrapper = (...args: unknown[]) => {
			this.removeListener(event, onceWrapper);
			listener.apply(this, args);
		};

		return this.addListener(event, onceWrapper);
	}

	public off(event: string, listener: EventListener): this {
		return this.removeListener(event, listener);
	}

	public removeListener(event: string, listener: EventListener): this {
		const events = getEvents(this);
		const listeners = events.get(event);

		if (listeners) {
			const index = listeners.indexOf(listener);

			if (index !== -1) {
				listeners.splice(index, 1);
			}
		}

		return this;
	}

	public removeAllListeners(event?: string): this {
		const events = getEvents(this);

		if (event) {
			events.delete(event);
		} else {
			events.clear();
		}

		return this;
	}

	public emit(event: string, ...args: unknown[]): boolean {
		const events = getEvents(this);
		const listeners = events.get(event);

		if (!listeners || listeners.length === 0) {
      // Special handling for 'error' event
			if (event === "error") {
				const [err] = args;

				if (err instanceof Error) {
					throw err;
				}

				throw new Error("Unhandled error event");
			}

			return false;
		}

		for (const listener of [...listeners]) {
			try {
				listener.apply(this, args);
			} catch (err) {
				console.error("Error in event listener:", err);
			}
		}

		return true;
	}

	public listeners(event: string): EventListener[] {
		const events = getEvents(this);

		return [
			...(events.get(event) || [])
		];
	}

	public rawListeners(event: string): EventListener[] {
		return this.listeners(event);
	}

	public listenerCount(event: string): number {
		const events = getEvents(this);

		return events.get(event)?.length || 0;
	}

	public eventNames(): string[] {
		const events = getEvents(this);

		return [
			...events.keys()
		];
	}

	public setMaxListeners(count: number): this {
		(this as EventStorage)[kMaxListeners] = count;

		return this;
	}

	public getMaxListeners(): number {
		return (this as EventStorage)[kMaxListeners] || 10;
	}

	public prependListener(event: string, listener: EventListener): this {
		const events = getEvents(this);

		if (!events.has(event)) {
			events.set(event, []);
		}

		events.get(event).unshift(listener);

		return this;
	}

	public prependOnceListener(event: string, listener: EventListener): this {
		const onceWrapper = (...args: unknown[]) => {
			this.removeListener(event, onceWrapper);
			listener.apply(this, args);
		};

		return this.prependListener(event, onceWrapper);
	}
}

// For Node.js compatibility, the module itself should be the EventEmitter class
// but also have EventEmitter as a property
// This allows both: `const EE = require('events')` and `const { EventEmitter } = require('events')`
const events = EventEmitter as typeof EventEmitter & {
	// eslint-disable-next-line ts/naming-convention -- Node's own name for it
	"EventEmitter": typeof EventEmitter;
	"once": (emitter: EventEmitter, event: string) => Promise<unknown[]>;
	"on": (emitter: EventEmitter, event: string) => AsyncIterable<unknown[]>;
	"getEventListeners": (emitter: EventEmitter, event: string) => EventListener[];
	"listenerCount": (emitter: EventEmitter, event: string) => number;
};

events.EventEmitter = EventEmitter;
events.once = async (emitter: EventEmitter, event: string): Promise<unknown[]> => {
	return new Promise((resolve, reject) => {
		function onEvent(...args: unknown[]) {
			emitter.removeListener("error", onError);
			resolve(args);
		}

		function onError(...args: unknown[]) {
			emitter.removeListener(event, onEvent);
			// eslint-disable-next-line ts/prefer-promise-reject-errors -- Node rejects with whatever the 'error' event passed
			reject(args[0]);
		}

		emitter.once(event, onEvent);
		emitter.once("error", onError);
	});
};

events.on = (emitter: EventEmitter, event: string) => {
	const iterator = {
		"next": async function() {
			return new Promise<{ "value": unknown[]; "done": boolean }>((resolve) => {
				emitter.once(event, (...args) => {
					resolve({ "value": args, "done": false });
				});
			});
		},
		[Symbol.asyncIterator]: function() {
			return this;
		}
	};

	return iterator as AsyncIterable<unknown[]>;
};

events.getEventListeners = (emitter: EventEmitter, event: string) => emitter.listeners(event);
events.listenerCount = (emitter: EventEmitter, event: string) => emitter.listenerCount(event);

export default events;
