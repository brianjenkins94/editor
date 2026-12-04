// The editor's: what's kept of upstream, the runtime, the virtual filesystem, the server bridge, the Vite dev server
// and the instrumenter. Upstream's demos, its Next.js support, npm and createContainer are cut.

export { VirtualFS } from './virtual-fs';
export type { FSNode, Stats, FSWatcher, WatchListener, WatchEventType } from './virtual-fs';
export { Runtime, execute } from './runtime';
export type { Module, RuntimeOptions, RequireFunction } from './runtime';
export { createRuntime } from './create-runtime';
export type { IRuntime, IExecuteResult, CreateRuntimeOptions, IRuntimeOptions, VFSSnapshot } from './runtime-interface';
export { createFsShim } from './shims/fs';
export type { FsShim } from './shims/fs';
export { createProcess } from './shims/process';
export type { Process, ProcessEnv } from './shims/process';
export * as path from './shims/path';
export * as http from './shims/http';
export * as net from './shims/net';
export * as events from './shims/events';
export * as stream from './shims/stream';
export * as url from './shims/url';
export * as querystring from './shims/querystring';
export * as util from './shims/util';
export { ServerBridge, getServerBridge, resetServerBridge } from './server-bridge';
export type { InitServiceWorkerOptions } from './server-bridge';
// Dev servers
export { DevServer } from './dev-server';
export type { DevServerOptions, ResponseData, HMRUpdate } from './dev-server';
export { ViteDevServer } from './frameworks/vite-dev-server';
export type { ViteDevServerOptions } from './frameworks/vite-dev-server';
// New shims for Vite support
export * as chokidar from './shims/chokidar';
export * as ws from './shims/ws';
export * as fsevents from './shims/fsevents';
export * as readdirp from './shims/readdirp';
export * as module from './shims/module';
export * as perf_hooks from './shims/perf_hooks';
export * as worker_threads from './shims/worker_threads';
export * as esbuild from './shims/esbuild';
export * as rollup from './shims/rollup';
export * as assert from './shims/assert';
