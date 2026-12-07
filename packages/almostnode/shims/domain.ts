/**
 * Node.js domain module shim
 * The domain module is deprecated but some packages still use it
 */

import { EventEmitter } from "node:events";

export class Domain extends EventEmitter {
	public members: unknown[] = [];

	public add(emitter: EventEmitter): void {
		this.members.push(emitter);
	}

	public remove(emitter: EventEmitter): void {
		const index = this.members.indexOf(emitter);

		if (index !== -1) {
			this.members.splice(index, 1);
		}
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance methods, and a domain in the editor doesn't track what runs in it */
	public bind<T extends (...args: unknown[]) => unknown>(callback: T): T {
		return callback;
	}

	public intercept<T extends (...args: unknown[]) => unknown>(callback: T): T {
		return callback;
	}

	public run<T>(fn: () => T): T {
		return fn();
	}

	public dispose(): void {
		this.members = [];
	}

	public enter(): void {
    // Stub
	}

	public exit(): void {
    // Stub
	}
	/* eslint-enable ts/class-methods-use-this */
}

export function create(): Domain {
	return new Domain();
}

// Active domain (deprecated but some packages check for it)
export const active: Domain | null = null;

export default {
	"Domain": Domain,
	"create": create,
	"active": active
};
