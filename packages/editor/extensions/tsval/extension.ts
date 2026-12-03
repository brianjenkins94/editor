import * as vscode from "vscode";
import { DebugAdapter } from "./debug-adapter";

export function activate(context: vscode.ExtensionContext): void {
	context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider("tsval", {
		"resolveDebugConfiguration": function(folder, configuration) {
			return {
				"type": "tsval",
				"request": "launch",
				"name": "Run",
				"program": vscode.window.activeTextEditor?.document.uri.path,
				...configuration
			};
		}
	}));

	context.subscriptions.push(vscode.debug.registerDebugAdapterDescriptorFactory("tsval", {
		"createDebugAdapterDescriptor": function() {
			return new vscode.DebugAdapterInlineImplementation(new DebugAdapter());
		}
	}));
}
