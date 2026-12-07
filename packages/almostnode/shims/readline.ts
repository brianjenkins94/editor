/**
 * readline shim - Terminal readline is not available in browser
 * Provides stubs for common usage patterns
 */

import { EventEmitter } from "node:events";

export interface ReadLineOptions {
	"input"?: unknown;
	"output"?: unknown;
	"terminal"?: boolean;
	"prompt"?: string;
}

export class Interface extends EventEmitter {
	public line = "";
	public cursor = 0;
	private promptText: string;

	public constructor(_options?: ReadLineOptions) {
		super();
		this.promptText = _options?.prompt ?? "";
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and there's no terminal to read from in the editor */
	public prompt(_preserveCursor?: boolean): void {
    // No-op in browser
	}

	public setPrompt(prompt: string): void {
		this.promptText = prompt;
	}

	public getPrompt(): string {
		return this.promptText;
	}

	public question(_query: string, callback: (answer: string) => void): void {
    // In browser, we can't get input - just call callback with empty
		setTimeout(function() {
			callback("");
		}, 0);
	}

	public pause(): this {
		return this;
	}

	public resume(): this {
		return this;
	}

	public close(): void {
		this.emit("close");
	}

	public write(_data: string, _key?: { "ctrl"?: boolean; "name"?: string }): void {
    // No-op
	}

	public getCursorPos(): { "rows": number; "cols": number } {
		return { "rows": 0, "cols": 0 };
	}
	/* eslint-enable ts/class-methods-use-this */
}

export function createInterface(options?: ReadLineOptions): Interface {
	return new Interface(options);
}

export function clearLine(_stream: unknown, _dir: number, _callback?: () => void): boolean {
	_callback?.();

	return true;
}

export function clearScreenDown(_stream: unknown, _callback?: () => void): boolean {
	_callback?.();

	return true;
}

export function cursorTo(_stream: unknown, _x: number, _y?: number, _callback?: () => void): boolean {
	_callback?.();

	return true;
}

export function moveCursor(_stream: unknown, _dx: number, _dy: number, _callback?: () => void): boolean {
	_callback?.();

	return true;
}

export function emitKeypressEvents(_stream: unknown, _interface?: Interface): void {
  // No-op
}

// Promises API
export const promises = {
	"createInterface": (options?: ReadLineOptions) => {
		const rl = createInterface(options);

		return {
			"question": (query: string) => new Promise<string>((resolve) => {
				rl.question(query, resolve);
			}),
			"close": () => { rl.close(); },
			[Symbol.asyncIterator]: async function *() {
        // No lines in browser
			}
		};
	}
};

export default {
	"Interface": Interface,
	"createInterface": createInterface,
	"clearLine": clearLine,
	"clearScreenDown": clearScreenDown,
	"cursorTo": cursorTo,
	"moveCursor": moveCursor,
	"emitKeypressEvents": emitKeypressEvents,
	"promises": promises
};
