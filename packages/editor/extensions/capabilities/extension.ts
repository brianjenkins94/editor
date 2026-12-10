import type * as vscode from "vscode";
import { installArguments } from "./arguments";
import { keepBaseline } from "./baseline";
import { installDecisions } from "./decisions";
import { publishFindings } from "./findings";
import { warnGrowth } from "./growth";

export function activate(context: vscode.ExtensionContext): void {
	installDecisions(context);
	publishFindings(context);
	keepBaseline(context);
	warnGrowth(context);
	installArguments(context);
}
