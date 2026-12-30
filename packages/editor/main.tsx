/** @jsxImportSource preact */
import { isEditorTop, seedFiles } from "./shared/instance";
import "./shared/hidden-timers";
import type { AgentLinked } from "./shared/agent-link";
import { createHub, createRpcClient, serve, windowTransport } from "@brianjenkins94/hub";
import { consoleCollector, DEBUG_MCP_URL, debugAsked, inPreview, installHubCollector, installWindowMessageProbe, linkDebugMcp, linkServiceWorkerHub, relayLoggerToHub, servePageTools, tapConsoleAndErrors } from "@brianjenkins94/observability";
import { ensureCrossOriginIsolated, serviceWorkerActive } from "./app/coi";
import { hostLog } from "./app/logging";
import { createVscodeWindow } from "./app/vscode";
import { AGENT_LINKED } from "./shared/agent-link";
import { reportArchitecture } from "./shared/architecture";
import { reportSpanMetrics } from "./shared/editor-metrics";
import { PREVIEW_WINDOW } from "./shared/page-tap";
import { site } from "./shared/site";
import { followResets, resetAsked, resetEditor, waitForReset } from "./shell/reset";

const reset = isEditorTop() ? resetAsked() : undefined;
const isolated = reset === undefined && ensureCrossOriginIsolated();

if (reset === "wait") {
	waitForReset();
} else if (reset !== undefined) {
	void resetEditor(site(), reset === "all");
} else if (isolated && isEditorTop()) {
	followResets();
	performance.mark("shell/import");
	void import("./shell/shell").then(({ renderShell }) => {
		renderShell(hostLog.span("editor.main.controlled", {}, async () => serviceWorkerActive()));
	});
} else if (isolated) {
	const files = Promise.all([seedFiles(), import("editor:workspace"), import("editor:types")]).then(([seeded, workspace, types]) => [...seeded === undefined ? workspace.default : Object.entries(seeded).map(([path, contents]) => ({ "path": `/workspace/${path}`, "contents": contents })), ...types.default]);

	const rootHub = createHub({ "id": "root" });

	const architecture = reportArchitecture(rootHub);

	installWindowMessageProbe(architecture, (source) => {
		if (source === window.parent) {
			return "shell";
		}

		return [...document.querySelectorAll("iframe")].some((frame) => frame.contentWindow === source && frame.src.includes("/__vscode__/host.html")) ? "workbench" : undefined;
	});
	const spans = reportSpanMetrics(rootHub);

	installHubCollector(rootHub, (record) => {
		// (what a preview's page says is its app's: printed by it already, and no error of the editor's)
		if (String(record.context?.["source"]).startsWith(PREVIEW_WINDOW)) {
			return;
		}

		// (this frame's own records are printed already, by its logger's console sink, or the browser's for an uncaught error)
		if (record.context?.["source"] !== "host") {
			consoleCollector(record);
		}

		spans.record(record);

		const attrs = (record.attrs ?? {}) as { "src"?: unknown; "line"?: unknown; "stack"?: unknown; "message"?: unknown; "reason"?: unknown };

		if (record.level === "error" && ("src" in attrs || record.message === "uncaught error" || record.message === "unhandled rejection" || record.message.startsWith("unhandledrejection: "))) {
			rootHub.publish("session.event", { "name": "error", "error": { "message": String(attrs.message ?? attrs.reason ?? record.message), "stack": typeof attrs.stack === "string" ? attrs.stack : undefined, "source": record.context?.["source"] } });
		}
	});

	relayLoggerToHub(rootHub, "host");
	tapConsoleAndErrors(rootHub, "host");
	const tab = crypto.randomUUID().slice(0, 8);
	const tabRpc = createRpcClient(rootHub);

	linkServiceWorkerHub(rootHub);
	serve(rootHub, "virtual.tab", () => tab);
	// What in this tab's architecture doesn't conform, for debug-mcp's architecture_state: addressed like a page tool,
	// but not announced as one.
	serve(rootHub, "tool.architecture_violations." + tab, async () => tabRpc.request("architecture.violations", undefined, { "timeoutMs": 10_000, "waitForResponderMs": 5000 }));
	// (another debug-mcp on this machine, as a second one run while developing it: `?debug-mcp-port=7379`)
	const debugMcpPort = Number(new URLSearchParams(location.search).get("debug-mcp-port"));

	const debugMcpUrl = Number.isInteger(debugMcpPort) && debugMcpPort > 0
		? `ws://localhost:${String(debugMcpPort)}`
		: DEBUG_MCP_URL;
	async function sayLinked(): Promise<void> {
		// (debug-mcp may be up before the shell is linked)
		if (await rootHub.whenInterested(AGENT_LINKED, 60_000)) {
			rootHub.publish(AGENT_LINKED, { "tab": tab, "url": debugMcpUrl } satisfies AgentLinked);
		}
	}

	// (one in another's preview window reaches it through that one, by the shell's link)
	if (!inPreview()) {
		linkDebugMcp(rootHub, debugMcpUrl, {
			"linked": sayLinked,
			...debugAsked()
				? { "retryMs": 5000 }
				: {}
		});

		if (debugAsked()) {
			void sayLinked();
		}
	}

	void Promise.all([import("./app/tools"), import("./app/repository-tools")]).then(([{ editorTools }, { followRepositoryTools }]) => {
		const tools = editorTools(rootHub);

		servePageTools(rootHub, {
			"tab": tab,
			"tools": tools,
			"served": function(set) {
				followRepositoryTools(rootHub, set, new Set(["page_eval", "page_query", ...tools.map(({ name }) => name)]), hostLog);
			}
		});
	});

	const embedded = window.parent !== window;

	const vscodeWindow = createVscodeWindow({
		"workspaceFolder": "/workspace",
		"files": files,
		"rootHub": rootHub,
		"onSave": (path: string, contents: string) => {
			hostLog.info("saved", { "path": path, "bytes": contents.length });
		}
	});

	if (embedded) {
		rootHub.link(windowTransport(window.parent));
		hostLog.info("shell link established");
		rootHub.subscribe("project.openFiles", (data) => {
			const request = data as { "files"?: { "path": string; "contents"?: string; "bytes"?: Uint8Array }[]; "openEditors"?: string[] } | null;

			if (Array.isArray(request?.files)) {
				vscodeWindow.replaceProject(request.files, request.openEditors ?? []);
				hostLog.info("project.openFiles", { "files": request.files.length });
			}
		});
	}
}
