import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "../extensions";
import { instance } from "../../shared/instance";
import { borrow, FILES, isPagesOwn, lend } from "../../shared/lent";
import { WORKSPACE_CHANGED } from "../../shared/workspace-changes";
import { takeTurnsWith } from "../runs/tabs";

// The files of the page's own editor, for one opened in it that a person has open them, as a second window on the same
// folder: both mount the one workspace, each tells the other what it changed, and the page's own keeps it in the browser
// (F-220).
const LENT_BY = "workspace";
const ASKED = "files";
const OUTER = "editor.files.openOuter";
const OWN = "editor.files.openOwn";
// (which it's on, for which of the two commands is offered)
const ON = "editor.files.on";

export const outerFilesExtension: OwnExtension = {
	"name": "outer-files",
	"contributes": {
		"commands": [
			{
				"command": OUTER,
				"title": "Open the Files of the Editor This One Is In",
				"category": "Files",
				"enablement": `${ON} == own`
			},
			{
				"command": OWN,
				"title": "Open This Editor's Own Files",
				"category": "Files",
				"enablement": `${ON} == outer`
			}
		]
	}
};

interface Lent { "workspace"?: SharedArrayBuffer; "instance": string }

export interface OuterFiles { "workspace": SharedArrayBuffer; "changedBy": (link: string) => boolean }

export const onOuterFiles = (): boolean => !isPagesOwn() && new URLSearchParams(window.parent.location.search).get(ASKED) === "outer";

export function lendFiles(hub: Hub, workspace: Promise<SharedArrayBuffer | undefined>): (link: string) => boolean {
	const borrowers = lend(hub, LENT_BY, {
		[FILES]: async () => ({ "workspace": await workspace, "instance": instance ?? "" } satisfies Lent)
	}, [WORKSPACE_CHANGED]);

	return (link) => borrowers.has(link);
}

// The outer editor's files, where they were asked for. An editor asked to open them opens no others.
export async function outerFiles(hub: Hub): Promise<OuterFiles | undefined> {
	if (!onOuterFiles()) {
		return undefined;
	}

	const borrowed = await borrow(hub, LENT_BY, [FILES], [WORKSPACE_CHANGED]);
	const lent = await borrowed?.rpc.request(FILES) as Lent | undefined;

	if (lent?.workspace === undefined) {
		throw new Error("The editor this one is in didn't give it its files.");
	}

	takeTurnsWith(lent.instance);

	return { "workspace": lent.workspace, "changedBy": (link) => link === borrowed.link };
}

function open(files: "outer" | undefined): void {
	const page = window.parent.parent;
	const url = new URL(page.location.href);

	if (files === undefined) {
		url.searchParams.delete(ASKED);
	} else {
		url.searchParams.set(ASKED, files);
	}

	page.location.replace(url.href);
}

export function installOuterFiles(vscode: typeof vscodeApi): void {
	if (isPagesOwn()) {
		return;
	}

	void vscode.commands.executeCommand("setContext", ON, onOuterFiles()
		? "outer"
		: "own");
	vscode.commands.registerCommand(OUTER, async function() {
		const agreed = "Open Them";
		const said = await vscode.window.showWarningMessage("Open the files of the editor this one is in?", {
			"modal": true,
			"detail": "They're the real ones: what's saved, run or committed here changes them there. If you're trying a change to the editor, commit what you want kept first."
		}, agreed);

		if (said === agreed) {
			open("outer");
		}
	});
	vscode.commands.registerCommand(OWN, function() {
		open(undefined);
	});
}
