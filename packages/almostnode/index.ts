// The editor's: what's kept of upstream, the runtime, the virtual filesystem, the server bridge, the Vite dev server
// and the instrumenter. Upstream's demos, its Next.js support, npm and createContainer are cut.

export { createRuntime } from "./create-runtime";
// Dev servers
export { DevServer } from "./dev-server";
export type { DevServerOptions, HMRUpdate, ResponseData } from "./dev-server";
export { ViteDevServer } from "./frameworks/vite-dev-server";
export type { ViteDevServerOptions } from "./frameworks/vite-dev-server";
export { execute, Runtime } from "./runtime";
export type { Module, RequireFunction, RuntimeOptions } from "./runtime";
export type { CreateRuntimeOptions, IExecuteResult, IRuntime, IRuntimeOptions, VFSSnapshot } from "./runtime-interface";
export { getServerBridge, resetServerBridge, ServerBridge } from "./server-bridge";
export type { InitServiceWorkerOptions } from "./server-bridge";
export * as assert from "./shims/assert";
// New shims for Vite support
export * as chokidar from "./shims/chokidar";
export * as esbuild from "./shims/esbuild";
export * as events from "./shims/events";
export { createFsShim } from "./shims/fs";
export type { FsShim } from "./shims/fs";
export * as fsevents from "./shims/fsevents";
export * as http from "./shims/http";
export * as module from "./shims/module";
export * as net from "./shims/net";
export * as path from "./shims/path";
// eslint-disable-next-line camelcase -- Node's module name
export * as perf_hooks from "./shims/perf_hooks";
export { createProcess } from "./shims/process";
export type { Process, ProcessEnv } from "./shims/process";
export * as querystring from "./shims/querystring";
export * as readdirp from "./shims/readdirp";
export * as rollup from "./shims/rollup";
export * as stream from "./shims/stream";
export * as url from "./shims/url";
export * as util from "./shims/util";
// eslint-disable-next-line camelcase -- Node's module name
export * as worker_threads from "./shims/worker_threads";
export * as ws from "./shims/ws";
export { VirtualFS } from "./virtual-fs";
export type { FSNode, FSWatcher, Stats, WatchEventType, WatchListener } from "./virtual-fs";
