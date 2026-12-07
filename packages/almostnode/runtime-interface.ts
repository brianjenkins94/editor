/**
 * Runtime Interface - Common interface for main-thread and worker runtimes
 */

export interface IRuntimeOptions {
	"cwd"?: string;
	"env"?: Record<string, string>;
	"onConsole"?: (method: string, args: unknown[]) => void;
}

export interface IModule {
	"id": string;
	"filename": string;
	"exports": unknown;
	"loaded": boolean;
	"children": IModule[];
	"paths": string[];
}

export interface IExecuteResult {
	"exports": unknown;
	"module": IModule;
}

/**
 * VFS snapshot for transferring to worker
 */
export interface VFSSnapshot {
	"files": VFSFileEntry[];
}

export interface VFSFileEntry {
	"path": string;
	"type": "file" | "directory";
	"content"?: string; // base64 encoded for binary files
}
