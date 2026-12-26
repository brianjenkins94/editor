import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { LinkPage } from "../shared/file-link";
import type { OwnExtension } from "./extensions";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { createRpcClient } from "@brianjenkins94/hub";
import { fileLinkHash, linkOfSelection, parseFileLink } from "../shared/file-link";

const COPY = "editor.files.copyLink";

export const fileLinksExtension: OwnExtension = {
	"name": "file-links",
	"contributes": {
		"commands": [
			{
				"command": COPY,
				"title": "Copy Link to Selection",
				"category": "Files"
			}
		],
		"menus": {
			"editor/context": [
				{
					"command": COPY,
					"when": "resourceScheme == file",
					"group": "9_cutcopypaste@9"
				}
			]
		}
	}
};

const askPage = async (hub: Hub): Promise<LinkPage> => await createRpcClient(hub).request("link.page", undefined, { "timeoutMs": 10_000, "waitForResponderMs": 120_000 }) as LinkPage;

// The file the address links to, shown once the workspace is the repository the address names: at once where it is, else
// when that has loaded, which asks again.
export async function followLink(vscode: typeof vscodeApi, hub: Hub, log: Logger): Promise<void> {
	const { hash, repo } = await askPage(hub);
	const link = parseFileLink(hash);

	if (link === undefined) {
		return;
	}

	if (repo !== undefined) {
		const origin = await createRpcClient(hub).request("git.origin", undefined, { "timeoutMs": 10_000, "waitForResponderMs": 120_000 }) as { "owner": string; "repo": string } | null;

		if (`${origin?.owner}/${origin?.repo}`.toLowerCase() !== `${repo.owner}/${repo.repo}`.toLowerCase()) {
			return;
		}
	}

	await log.span("editor.workbench.file-links.follow", { "path": link.path }, async (span) => {
		try {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, link.path));
			const { start, end = start } = link;

			await vscode.window.showTextDocument(document, {
				"preview": false,
				...start !== undefined && {
					"selection": document.validateRange(new vscode.Range(
						start.line - 1,
						(start.column ?? 1) - 1,
						end.line - 1,
						// (a line alone is the whole of it)
						(end.column ?? Number.MAX_SAFE_INTEGER) - 1
					))
				}
			});
		} catch (error) {
			span.warn("couldn't open what the address links to", { "error": failureText(error) });
			void vscode.window.showWarningMessage(`The address links to ${link.path}, which couldn't be opened here: ${failureText(error)}`);
		}
	});
}

export function installFileLinks(vscode: typeof vscodeApi, hub: Hub, log: Logger): void {
	const follow = (): void => {
		void followLink(vscode, hub, log).catch((error: unknown) => {
			log.error("couldn't follow the address's link", { "error": failureText(error) });
		});
	};

	hub.subscribe("link.changed", follow);
	follow();

	vscode.commands.registerCommand(COPY, async () => {
		const editor = vscode.window.activeTextEditor;

		if (editor?.document.uri.scheme !== "file") {
			void vscode.window.showWarningMessage("Open a file of the workspace to copy a link to it.");

			return;
		}

		const { document, selection } = editor;
		const hash = fileLinkHash(linkOfSelection(vscode.workspace.asRelativePath(document.uri, false), selection, (line) => document.lineAt(line).text.length));

		await vscode.env.clipboard.writeText((await askPage(hub)).address + hash);
		void vscode.window.showInformationMessage(`Copied a link to ${hash.slice("#/".length)}`);
	});
}
