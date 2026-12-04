/**
 * Node.js tty module shim
 * Provides terminal detection utilities
 */

import { Readable, Writable } from "./stream";

export class ReadStream extends Readable {
	public isTTY = false;
	public isRaw = false;

	public setRawMode(mode: boolean): this {
		this.isRaw = mode;

		return this;
	}
}

export class WriteStream extends Writable {
	public isTTY = false;
	public columns = 80;
	public rows = 24;

	public clearLine(dir: number, callback?: () => void): boolean {
		if (callback) { callback(); }

		return true;
	}

	public clearScreenDown(callback?: () => void): boolean {
		if (callback) { callback(); }

		return true;
	}

	public cursorTo(x: number, y?: number, callback?: () => void): boolean {
		if (callback) { callback(); }

		return true;
	}

	public moveCursor(dx: number, dy: number, callback?: () => void): boolean {
		if (callback) { callback(); }

		return true;
	}

	public getColorDepth(env?: object): number {
		return 1; // No color support in browser
	}

	public hasColors(count?: number | object, env?: object): boolean {
		return false;
	}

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
