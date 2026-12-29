import type * as vscodeApi from "vscode";
import { numbersPane } from "./numbers";
import { renderer } from "./renderer";

export function activate(context: vscodeApi.ExtensionContext): void {
	context.subscriptions.push(...numbersPane(), renderer());
}
