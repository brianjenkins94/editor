// The editor's: what's kept of upstream, the runtime, the virtual filesystem, the server bridge, the Vite dev server
// and the instrumenter. Upstream's demos, its Next.js support, npm and createContainer are cut.

// Dev servers
export { DevServer } from "./dev-server";
export type { DevServerOptions, HMRUpdate, ResponseData } from "./dev-server";
export { ViteDevServer } from "./frameworks/vite-dev-server";
export type { ViteDevServerOptions } from "./frameworks/vite-dev-server";
export { execute, Runtime } from "./runtime";
export type { Module, RequireFunction, RuntimeOptions } from "./runtime";
export type { IRuntimeOptions, VFSSnapshot } from "./runtime-interface";
export { getServerBridge, resetServerBridge, ServerBridge } from "./server-bridge";
export type { InitServiceWorkerOptions } from "./server-bridge";
export { createFsShim } from "./shims/fs";
export type { FsShim } from "./shims/fs";
export * as http from "./shims/http";
export * as module from "./shims/module";
export * as net from "./shims/net";
// eslint-disable-next-line camelcase -- Node's module name
export * as perf_hooks from "./shims/perf_hooks";
export { createProcess } from "./shims/process";
export type { Process, ProcessEnv } from "./shims/process";
export * as stream from "./shims/stream";
export * as util from "./shims/util";
// eslint-disable-next-line camelcase -- Node's module name
export * as worker_threads from "./shims/worker_threads";
export { VirtualFS } from "./virtual-fs";
export type { FSNode, FSWatcher, Stats, WatchEventType, WatchListener } from "./virtual-fs";
