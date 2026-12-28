/// <reference types="vite/client" />
import type { Hub } from "@brianjenkins94/hub";
import type { Juvy, Schema } from "@brianjenkins94/util/juvy";
import type { ResolvedCommandContext } from "just-bash/browser";
import type { RunTerminal } from "../../run";
import type { RunInfo } from "../../shared/runs";
import type { NodeOutput, NodeRunner, Typing } from "../programs/node-runner";
import type { BashSession } from "./session";

export interface CommandDefinition {
	"name": string;
	"summary": string;
	"options"?: Schema;
	"stopEarly"?: boolean;
	"subcommands"?: Record<string, SubcommandDefinition>;
	"streaming"?: boolean;
	"notHere"?: string;
	"subcommandsNotHere"?: Record<string, string>;
	// (options before a subcommand, each taking the argument after it, by what they're handed to the handler as: git's -C
	// and -c)
	"leading"?: Record<string, string>;
}

export interface SubcommandDefinition {
	"summary": string;
	"options"?: Schema;
	"stopEarly"?: boolean;
	"aliases"?: string[];
	"numberIs"?: string;
}

export interface CommandHost {
	"api": typeof import("vscode");
	"runner": NodeRunner;
	"hub": Hub;
	"writeLive": NodeOutput;
	"typing": Typing;
	// (the terminal a line's program is in, which one run in the background, or with none to show it, isn't)
	"screen"?: Omit<RunTerminal, "reads" | "writes">;
	"captured": () => boolean;
	"origin": RunInfo["origin"];
	"session": () => Promise<BashSession>;
	"history": { "lines": () => string[]; "clear": () => void };
}

// (stdout as bytes, a character each, where it isn't text: git http-backend's packs)
export interface CommandResult { "stdout": string; "stderr": string; "exitCode": number; "stdoutKind"?: "bytes" }

export type Handler = (config: Juvy, ctx: ResolvedCommandContext, leading: Record<string, string[]>) => Promise<CommandResult>;

export type Implementation = Handler | Record<string, Handler>;

export type CommandFactory = (host: CommandHost) => Implementation;

const found = import.meta.glob<CommandDefinition>("./commands/*/command.ts", { "eager": true, "import": "default" });

export const COMMANDS: readonly CommandDefinition[] = Object.entries(found).map(([path, definition]) => {
	const folder = path.split("/").at(-2);

	if (definition.name !== folder) {
		throw new Error(`terminal: ${path} defines \`${definition.name}\` — a command's folder is its name`);
	}

	return definition;
}).sort((left, right) => left.name.localeCompare(right.name));

export const STREAMING: ReadonlySet<string> = new Set(COMMANDS.filter((command) => command.streaming === true).map((command) => command.name));
