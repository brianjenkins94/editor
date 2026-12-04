// The editor's: only the same-thread runtime; upstream's worker and sandbox runtimes are cut.

import type { CreateRuntimeOptions, IExecuteResult, IRuntime, IRuntimeOptions } from "./runtime-interface";
import type { VirtualFS } from "./virtual-fs";
import { Runtime } from "./runtime";

/**
 * Wrapper that makes the synchronous Runtime conform to the async IRuntime interface
 */
class AsyncRuntimeWrapper implements IRuntime {
	private readonly runtime: Runtime;

	public constructor(vfs: VirtualFS, options: IRuntimeOptions = {}) {
		this.runtime = new Runtime(vfs, options);
	}

	public async execute(code: string, filename?: string): Promise<IExecuteResult> {
		return Promise.resolve(this.runtime.execute(code, filename));
	}

	public async runFile(filename: string): Promise<IExecuteResult> {
		return Promise.resolve(this.runtime.runFile(filename));
	}

	public clearCache(): void {
		this.runtime.clearCache();
	}

	public getVFS(): VirtualFS {
		return this.runtime.getVFS();
	}

  /**
   * Get the underlying sync Runtime for direct access to sync methods
   */
	public getSyncRuntime(): Runtime {
		return this.runtime;
	}
}

// eslint-disable-next-line ts/require-await -- a failure to construct rejects, as callers expect of an async API
export async function createRuntime(
	vfs: VirtualFS,
	options: CreateRuntimeOptions = {}
): Promise<IRuntime> {
	const { "sandbox": _sandbox, "dangerouslyAllowSameOrigin": _sameOrigin, "useWorker": _useWorker, ...runtimeOptions } = options;

	return new AsyncRuntimeWrapper(vfs, runtimeOptions);
}

// Re-export types and classes for convenience
export { Runtime } from "./runtime";
export type {
	CreateRuntimeOptions,
	IExecuteResult,
	IRuntime,
	IRuntimeOptions,
	VFSSnapshot
} from "./runtime-interface";
