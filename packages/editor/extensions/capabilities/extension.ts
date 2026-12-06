import type * as vscode from "vscode";
import { publishFindings } from "./findings";

export function activate(context: vscode.ExtensionContext): void {
	publishFindings(context);
}
