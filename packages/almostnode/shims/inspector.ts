/**
 * inspector shim - V8 inspector is not available in browser
 */

import { EventEmitter } from "node:events";

/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
export class Session extends EventEmitter {
	public connect(): void {
		// (there's no inspector in the editor, so there's nothing to connect to)
	}

	public connectToMainThread(): void {
		// (there's no inspector in the editor, so there's nothing to connect to)
	}

	public disconnect(): void {
		// (there's no inspector in the editor, so there's nothing to disconnect from)
	}

	public post(_method: string, _params?: object, _callback?: (err: Error | null, result?: object) => void): void {
		if (_callback) {
			setTimeout(_callback, 0, null, {});
		}
	}
}
/* eslint-enable ts/class-methods-use-this */

export function open(_port?: number, _host?: string, _wait?: boolean): void {
	// (there's no inspector in the editor, so there's nothing to open)
}

export function close(): void {
	// (there's no inspector in the editor, so there's nothing to close)
}

export function url(): string | undefined {
	return undefined;
}

export function waitForDebugger(): void {
	// (there's no debugger in the editor to wait for)
}

export const { console } = globalThis;

export default {
	"Session": Session,
	"open": open,
	"close": close,
	"url": url,
	"waitForDebugger": waitForDebugger,
	"console": console
};
