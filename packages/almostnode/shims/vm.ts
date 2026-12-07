/**
 * vm shim - Basic VM functionality using eval
 */

export class Script {
	private readonly code: string;

	public constructor(code: string, _options?: object) {
		this.code = code;
	}

	public runInThisContext(_options?: object): unknown {
		// eslint-disable-next-line no-eval -- running code is what vm is for
		return (0, eval)(this.code);
	}

	public runInNewContext(contextObject?: object, _options?: object): unknown {
		const keys = contextObject
			? Object.keys(contextObject)
			: [];
		const values = contextObject
			? Object.values(contextObject)
			: [];
		// eslint-disable-next-line no-new-func, ts/no-implied-eval -- running code is what vm is for
		const fn = new Function(...keys, `return eval(${JSON.stringify(this.code)})`);

		return fn(...values);
	}

	public runInContext(_context: object, _options?: object): unknown {
		return this.runInNewContext(_context, _options);
	}

	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public createCachedData(): Buffer {
		return Buffer.from("");
	}
}

export function createContext(contextObject?: object, _options?: object): object {
	return contextObject || {};
}

export function isContext(_sandbox: object): boolean {
	return true;
}

export function runInThisContext(code: string, _options?: object): unknown {
	// eslint-disable-next-line no-eval -- running code is what vm is for
	return (0, eval)(code);
}

export function runInNewContext(code: string, contextObject?: object, _options?: object): unknown {
	const script = new Script(code);

	return script.runInNewContext(contextObject);
}

export function runInContext(code: string, context: object, _options?: object): unknown {
	return runInNewContext(code, context);
}

export function compileFunction(code: string, params?: string[], _options?: object): (...args: unknown[]) => unknown {
	// eslint-disable-next-line no-new-func, ts/no-implied-eval -- running code is what vm is for
	return new Function(...(params || []), code) as (...args: unknown[]) => unknown;
}

export class Module {
	public readonly status: string = "unlinked";
	public readonly identifier: string = "";

	public constructor(_code: string, _options?: object) {
		// (the editor doesn't link modules, so there's nothing to keep)
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is instance members, and the editor doesn't link modules */
	public get context(): object { return {}; }
	public get namespace(): object { return {}; }
	public link(_linker: unknown): Promise<void> { return Promise.resolve(); }
	public evaluate(_options?: object): Promise<unknown> { return Promise.resolve(); }
	/* eslint-enable ts/class-methods-use-this */
}

export class SourceTextModule extends Module {}
export class SyntheticModule extends Module {
	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public setExport(_name: string, _value: unknown): void {
		// (the editor doesn't evaluate modules, so there's nowhere to export to)
	}
}

export default {
	"Script": Script,
	"createContext": createContext,
	"isContext": isContext,
	"runInThisContext": runInThisContext,
	"runInNewContext": runInNewContext,
	"runInContext": runInContext,
	"compileFunction": compileFunction,
	"Module": Module,
	"SourceTextModule": SourceTextModule,
	"SyntheticModule": SyntheticModule
};
