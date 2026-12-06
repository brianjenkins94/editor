import type * as vscode from "vscode";
import { keepBaseline } from "./baseline";
import { publishFindings } from "./findings";
import { warnGrowth } from "./growth";

export function activate(context: vscode.ExtensionContext): void {
	publishFindings(context);
	keepBaseline(context);
	warnGrowth(context);
}
