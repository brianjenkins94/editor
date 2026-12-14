/**
 * Runtime Interface - Common interface for main-thread and worker runtimes
 */

export interface IRuntimeOptions {
	"cwd"?: string;
	"env"?: Record<string, string>;
	"onConsole"?: (method: string, args: unknown[]) => void;
}
