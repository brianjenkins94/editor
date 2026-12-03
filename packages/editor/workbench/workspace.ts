import type { IFileChange, IFileSystemProviderWithFileReadWriteCapability, IStat } from "@brianjenkins94/monaco-vscode-api/main";
import type { fs as zenfs } from "@zenfs/core";
import { FileChangeType, FileSystemProviderCapabilities, FileSystemProviderError, FileSystemProviderErrorCode, FileType, Uri } from "@brianjenkins94/monaco-vscode-api/main";

type Workspace = typeof zenfs;

async function asVscode<T>(operation: Promise<T>): Promise<T> {
	return operation.catch(function(error: unknown) {
		throw (error as { "code"?: string }).code === "ENOENT"
			? FileSystemProviderError.create(error as Error, FileSystemProviderErrorCode.FileNotFound)
			: error;
	});
}

function typeOf(stats: { "isDirectory": () => boolean }): FileType {
	return stats.isDirectory()
		? FileType.Directory
		: FileType.File;
}

function never() {
	return {
		"dispose": function() { /* nothing to undo */ }
	};
}

export function workspaceProvider(workspace: Workspace) {
	const listeners = new Set<(changes: readonly IFileChange[]) => void>();

	const provider: IFileSystemProviderWithFileReadWriteCapability = {
		"capabilities": FileSystemProviderCapabilities.FileReadWrite,
		"onDidChangeCapabilities": never,
		"onDidChangeFile": function(listener) {
			listeners.add(listener);

			return {
				"dispose": function() {
					listeners.delete(listener);
				}
			};
		},
		"watch": never,
		"stat": async function(resource): Promise<IStat> {
			const stats = await asVscode(workspace.promises.stat(resource.path));

			return {
				"type": typeOf(stats),
				"ctime": stats.ctimeMs,
				"mtime": stats.mtimeMs,
				"size": stats.size
			};
		},
		"readdir": async function(resource) {
			const entries = await asVscode(workspace.promises.readdir(resource.path, { "withFileTypes": true }));

			return entries.map((entry) => [
				entry.name,
				typeOf(entry)
			] as [string, FileType]);
		},
		"readFile": async function(resource) {
			return asVscode(workspace.promises.readFile(resource.path));
		},
		"writeFile": async function(resource, content) {
			await workspace.promises.writeFile(resource.path, content);
		},
		"mkdir": async function(resource) {
			await workspace.promises.mkdir(resource.path);
		},
		"delete": async function() {
			throw new Error("Not yet implemented.");
		},
		"rename": async function() {
			throw new Error("Not yet implemented.");
		}
	};

	return {
		"provider": provider,
		"added": function(paths: string[]) {
			const changes = paths.map((path) => ({
				"type": FileChangeType.ADDED,
				"resource": Uri.file(path)
			}));

			for (const listener of listeners) {
				listener(changes);
			}
		}
	};
}
