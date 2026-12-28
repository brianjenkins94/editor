/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { WorkbenchFile } from "@brianjenkins94/monaco-vscode-api/main";
import { serve } from "@brianjenkins94/hub";
import { windowServerTransport } from "../shared/pane-link";
import { hostLog } from "./logging";
import { workbenchSite } from "./workbench-site";

const PANE_ID = "editor";

export interface VscodeWindowOptions {
	"files"?: WorkbenchFile[] | Promise<WorkbenchFile[]>;
	"workspaceFolder"?: string;
	"onSave"?: (path: string, contents: string) => void;
	"rootHub"?: Hub;
}

export interface ProjectFile { "path": string; "contents"?: string; "bytes"?: Uint8Array }

export interface VscodeWindowHandle {
	"replaceProject": (files: ProjectFile[], openEditors: string[]) => void;
}

let booted = false;

export function createVscodeWindow(options: VscodeWindowOptions = {}): VscodeWindowHandle {
	if (booted) {
		return { "replaceProject": () => { /* singleton already booted elsewhere */ } };
	}

	booted = true;

	const span = hostLog.span("editor.app.vscode.editor-window");

	let markReady: () => void;
	const whenReady = new Promise<void>((resolve) => {
		markReady = resolve;
	});

	const { files = [], workspaceFolder, onSave, rootHub } = options;

	const iframe = document.createElement("iframe");

	const query = new URLSearchParams({ "pane": PANE_ID });

	for (const extension of new URLSearchParams(location.search).getAll("extension")) {
		query.append("extension", extension);
	}

	void workbenchSite().then(function(at) {
		iframe.src = at + "__vscode__/host.html?" + query.toString();
	}, function(error: unknown) {
		span.error("the workbench's site couldn't be found", { "error": String(error) });
	});

	// eslint-disable-next-line webawesome/no-inline-styles, webawesome/no-css-in-strings -- an iframe filling its own mount box; not themeable chrome
	iframe.style.cssText = "width:100%;height:100%;border:0;display:block;";
	// eslint-disable-next-line webawesome/no-inline-styles -- give the mount box a definite height so the iframe can measure at boot
	document.body.style.height ||= "100%";
	document.body.appendChild(iframe);
	span.info("workbench mounted (fill)", { "pane": PANE_ID });

	if (rootHub === undefined) {
		throw new Error("createVscodeWindow requires a rootHub — the workbench boots over it");
	}

	const paneHub = rootHub;

	paneHub.link(windowServerTransport(PANE_ID, () => iframe.contentWindow ?? undefined));

	serve(paneHub, "workbench.init", async () => ({ "files": await files, "workspaceFolder": workspaceFolder }));

	paneHub.subscribe("workbench.online", () => {
		span.end();
		markReady();
	});
	paneHub.subscribe("workbench.save", (data) => {
		const save = data as { "path"?: string; "contents"?: string };

		if (typeof save.path === "string" && typeof save.contents === "string") {
			onSave?.(save.path, save.contents);
		}
	});

	const replaceProject = (projectFiles: ProjectFile[], entryFiles: string[]): void => {
		void whenReady.then(() => {
			paneHub.publish("workbench.openProject", { "files": projectFiles, "openEditors": entryFiles, "replace": true });
		});
	};

	return { "replaceProject": replaceProject };
}
