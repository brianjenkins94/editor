import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { LOADING } from "@brianjenkins94/editor-api/git";
import { fs as store } from "@zenfs/core";
import { fileLinkHash, linkOfSelection, parseFileLink } from "../shared/file-link";
import { callerFs } from "../shared/fs-caller";
import * as gitEngine from "./git-engine";

const workspaceStore = callerFs(store, "file-links");

const ROOT = "/workspace";

let wanted: string | undefined;

function shell(): Window | undefined {
	return ((window.opener as Window | null) ?? window.parent).parent;
}

function page(): Location | undefined {
	try {
		return shell()?.location;
	} catch {
		return undefined;
	}
}

const repoOfPage = (pathname: string): string | undefined => /\/env\/([^/]+)\/([^/]+)\/?$/u.exec(pathname)?.slice(1).map((part) => decodeURIComponent(part)).join("/");

export async function showLinked(vscode: typeof vscodeApi, log: Logger): Promise<void> {
	const link = wanted === undefined
		? undefined
		: parseFileLink(wanted);

	if (link === undefined) {
		wanted = undefined;

		return;
	}

	if (workspaceStore.existsSync(`${ROOT}/${LOADING}`)) {
		return;
	}

	const repo = repoOfPage(page()?.pathname ?? "");

	if (repo !== undefined && (await gitEngine.githubRepo())?.toLowerCase() !== repo.toLowerCase()) {
		return;
	}

	wanted = undefined;

	await log.span("editor.workbench.file-links.show", { "path": link.path }, async (span) => {
		const uri = vscode.Uri.file(`${ROOT}/${link.path}`);
		const kind = await Promise.resolve(vscode.workspace.fs.stat(uri)).then((stat) => stat.type, () => undefined);

		if (kind === undefined) {
			span.end({ "found": false });
			void vscode.window.showWarningMessage(`The link's file, ${link.path}, isn't in this workspace.`);

			return;
		}

		if ((kind & vscode.FileType.Directory) !== 0) {
			await vscode.commands.executeCommand("revealInExplorer", uri);

			return;
		}

		const document = await vscode.workspace.openTextDocument(uri);
		const lineOf = (line: number): number => Math.min(Math.max(line, 1), document.lineCount) - 1;
		const { start, end } = link;
		let selection: vscodeApi.Selection | undefined;

		if (start !== undefined) {
			const from = new vscode.Position(lineOf(start.line), (start.column ?? 1) - 1);
			const last = end ?? (start.column === undefined
				? { "line": start.line }
				: undefined);
			const to = last === undefined
				? from
				: new vscode.Position(lineOf(last.line), last.column === undefined
						? document.lineAt(lineOf(last.line)).text.length
						: last.column - 1);

			selection = new vscode.Selection(document.validatePosition(from), document.validatePosition(to));
		}

		const editor = await vscode.window.showTextDocument(document, {
			"preview": false,
			...selection === undefined
				? {}
				: { "selection": selection }
		});

		if (selection !== undefined) {
			editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
		}

		span.end({
			"found": true,
			"count": selection === undefined
				? 0
				: selection.end.line - selection.start.line + 1
		});
	});
}

export function installFileLinks(vscode: typeof vscodeApi, log: Logger): void {
	const follow = (): void => {
		const hash = page()?.hash ?? "";

		if (parseFileLink(hash) !== undefined) {
			wanted = hash;
			void showLinked(vscode, log).catch((error: unknown) => {
				log.error("the link's file couldn't be shown", {
					"error": failureText(error)
				});
			});
		}
	};

	follow();
	shell()?.addEventListener("hashchange", follow);

	vscode.commands.registerCommand("editor.files.copyLink", async () => log.span("editor.workbench.file-links.copy", {}, async (span) => {
		const editor = vscode.window.activeTextEditor;
		const where = page();

		if (editor === undefined || where === undefined || !editor.document.uri.path.startsWith(`${ROOT}/`)) {
			span.end({ "copied": false });
			void vscode.window.showWarningMessage("Copy Link: open a workspace file first.");

			return undefined;
		}

		const path = editor.document.uri.path.slice(ROOT.length + 1);
		const hash = fileLinkHash(linkOfSelection(path, editor.selection, (line) => editor.document.lineAt(line).text.length));
		const url = `${where.origin}${where.pathname}${where.search}${hash}`;

		await vscode.env.clipboard.writeText(url);
		span.end({ "copied": true, "path": path });
		void vscode.window.showInformationMessage(`Copied a link to ${hash.slice(2)}.`);

		return url;
	}));
}
