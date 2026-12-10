import type { CommandTotals } from "../command-tap";
import { observe } from "@brianjenkins94/observability";
import * as vscode from "vscode";
import { storeNode } from "../../shared/architecture-zenfs";
import { ARCH_COMMANDS } from "../command-tap";
import { registerAgentTools } from "./agent-tools";
import { registerGitPush } from "./git-push";
import { bridgeHub } from "./hub";
import { registerLogChannel } from "./log-channel";
import { registerMessageChannel } from "./message-channel";
import { registerPerformanceStatus } from "./performance-status";

export interface BridgeExports {
	"toWorkbench": vscode.Event<unknown>;
	"fromWorkbench": (message: unknown) => void;
}

const { "log": bridgeLog, architecture } = observe(bridgeHub);

export function activate(context: vscode.ExtensionContext): BridgeExports {
	const incoming = new vscode.EventEmitter<unknown>();
	const outgoing = new vscode.EventEmitter<unknown>();

	context.subscriptions.push(incoming, outgoing, {
		"dispose": bridgeHub.link({
			"send": (message) => { outgoing.fire(message); },
			"listen": (onMessage) => {
				const subscription = incoming.event(onMessage);

				return () => subscription.dispose();
			}
		})
	});

	context.subscriptions.push({
		"dispose": bridgeHub.subscribe("bridge.ready", (data) => {
			bridgeLog.info("worker joined", data as Record<string, unknown>);
		})
	});

	registerLogChannel(context);
	registerMessageChannel(context);
	registerPerformanceStatus(context);
	registerAgentTools(context);
	registerGitPush(context);

	const seen = new Map<string, Map<string, number>>();
	const owners = new Map<string, string>();
	const spawned = new Set<string>();
	const extensionNode = (name: string, host: string): string => {
		const id = `ext:${name}`;

		if (!spawned.has(id)) {
			spawned.add(id);
			architecture.spawn({ "id": id, "label": name === "vscode" ? "VS Code" : name, "container": name === "vscode" || host.startsWith("LocalProcess") ? "workbench" : "extHostWorker", "detail": name === "vscode" ? "its own commands and its built-in extensions'" : "extension", "dynamic": true });
		}

		return id;
	};

	context.subscriptions.push(vscode.commands.registerCommand(ARCH_COMMANDS, (raw: unknown) => {
		const { host, registered, calls, files = [] } = (raw ?? {}) as Partial<CommandTotals>;

		if (typeof host !== "string" || !Array.isArray(registered) || !Array.isArray(calls)) {
			return;
		}

		for (const [command, extension] of registered) {
			owners.set(command, `${extension}\0${host}`);
			extensionNode(extension, host);
		}

		const before = seen.get(host) ?? new Map<string, number>();

		for (const [caller, command, count] of calls) {
			const key = `${caller}\0${command}`;
			const owner = owners.get(command.split(" ")[0])?.split("\0") ?? ["vscode", "LocalProcess"];
			const from = extensionNode(caller, host);
			const to = extensionNode(owner[0], owner[1]);

			for (let call = before.get(key) ?? 0; call < count; call += 1) {
				architecture.record(from, to, "request", "cmd " + command);
			}

			before.set(key, count);
		}

		for (const [extension, operation, shape, count] of files) {
			const key = `${extension}\0${operation}\0${shape}`;
			const from = extensionNode(extension, host);

			for (let done = before.get(key) ?? 0; done < count; done += 1) {
				architecture.record(from, storeNode(shape), "request", operation);
			}

			before.set(key, count);
		}

		seen.set(host, before);
	}));

	return {
		"toWorkbench": outgoing.event,
		"fromWorkbench": (message: unknown) => {
			incoming.fire(message);
		}
	};
}
