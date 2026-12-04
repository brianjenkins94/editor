// The editor's: only the same-thread runtime; upstream's worker and sandbox runtimes are cut.

import { Runtime } from './runtime';
import type { VirtualFS } from './virtual-fs';
import type { IRuntime, IExecuteResult, CreateRuntimeOptions, IRuntimeOptions } from './runtime-interface';

/**
 * Wrapper that makes the synchronous Runtime conform to the async IRuntime interface
 */
class AsyncRuntimeWrapper implements IRuntime {
  private runtime: Runtime;

  constructor(vfs: VirtualFS, options: IRuntimeOptions = {}) {
    this.runtime = new Runtime(vfs, options);
  }

  async execute(code: string, filename?: string): Promise<IExecuteResult> {
    return Promise.resolve(this.runtime.execute(code, filename));
  }

  async runFile(filename: string): Promise<IExecuteResult> {
    return Promise.resolve(this.runtime.runFile(filename));
  }

  clearCache(): void {
    this.runtime.clearCache();
  }

  getVFS(): VirtualFS {
    return this.runtime.getVFS();
  }

  /**
   * Get the underlying sync Runtime for direct access to sync methods
   */
  getSyncRuntime(): Runtime {
    return this.runtime;
  }
}

export async function createRuntime(
  vfs: VirtualFS,
  options: CreateRuntimeOptions = {}
): Promise<IRuntime> {
  const { sandbox: _sandbox, dangerouslyAllowSameOrigin: _sameOrigin, useWorker: _useWorker, ...runtimeOptions } = options;

  return new AsyncRuntimeWrapper(vfs, runtimeOptions);
}

// Re-export types and classes for convenience
export { Runtime } from './runtime';
export type {
  IRuntime,
  IExecuteResult,
  IRuntimeOptions,
  CreateRuntimeOptions,
  VFSSnapshot,
} from './runtime-interface';
