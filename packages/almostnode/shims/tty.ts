/**
 * Node.js tty module shim
 * Provides terminal detection utilities
 */

import { Readable, Writable } from "node:stream";

export class ReadStream extends Readable {
	public isTTY = false;
	public isRaw = false;

	public setRawMode(mode: boolean): this {
		this.isRaw = mode;

		return this;
	}

	// (no terminal is behind it to ask)
	public override _read(): void {
		// (nothing to ask for)
	}
}

export class WriteStream extends Writable {
	public isTTY = false;
	public columns = 80;
	public rows = 24;

	// (no terminal is behind it to show what's written, so it's dropped)
	public override _write(chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
		callback();
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
	public clearLine(dir: number, callback?: () => void): boolean {
		if (callback) {
			callback();
		}

		return true;
	}

	public clearScreenDown(callback?: () => void): boolean {
		if (callback) {
			callback();
		}

		return true;
	}

	public cursorTo(x: number, y?: number, callback?: () => void): boolean {
		if (callback) {
			callback();
		}

		return true;
	}

	public moveCursor(dx: number, dy: number, callback?: () => void): boolean {
		if (callback) {
			callback();
		}

		return true;
	}

	public getColorDepth(env?: object): number {
		return 1; // No color support in browser
	}

	public hasColors(count?: number | object, env?: object): boolean {
		return false;
	}
	/* eslint-enable ts/class-methods-use-this */

	public getWindowSize(): [number, number] {
		return [this.columns, this.rows];
	}
}

export function isatty(fd: number): boolean {
	return false; // Browser is never a TTY
}

export default {
	"ReadStream": ReadStream,
	"WriteStream": WriteStream,
	"isatty": isatty
};
