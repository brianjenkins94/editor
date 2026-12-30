/** @jsxImportSource preact */
import type { RailItem } from "@brianjenkins94/icon-rail";
import type { VsCodeColors } from "theme/vscode-colors";
import type { ShellContext, ShellFeature } from "./feature";
import { createHub, createRpcClient, windowTransport } from "@brianjenkins94/hub";
import { linkPreviewHost, relayLoggerToHub, tapConsoleAndErrors } from "@brianjenkins94/observability";
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { editorFrame, injectGlobals, mainWrap, railRegion, sideHost, spacer, splitPane, topBar } from "theme/styles/shell";
import { applyVsCodeColors } from "theme/vscode-colors";
import { reportArchitecture } from "../shared/architecture";
import { reportShellMetrics } from "../shared/editor-metrics";
import { activity } from "./activity";
import { renderAgent } from "./agent";
import { BacklogPane } from "./backlog";
import { commit } from "./commit";
import { errorReports } from "./error-reports";
import { fileLinks } from "./file-links";
import { renderGitPanel } from "./git-panel";
import { github } from "./github-control";
import { previewWindows } from "./preview-windows";
import { push } from "./push";
import { sites } from "./sites";
import { repoLoad } from "./repo-load";
import { runMenu } from "./run-menu";
import { signIn } from "./sign-in";
import "@brianjenkins94/async-view";
import "@brianjenkins94/confirm-inline";
import "@brianjenkins94/heading-row";
import "@brianjenkins94/icon-button";
import "@brianjenkins94/icon-rail";
import "@brianjenkins94/inline-form";
import "@brianjenkins94/status-line";
import "@brianjenkins94/toolbar-popover";
import "theme/components/page";
import "theme/components/popover";
import "theme/components/button";
import "theme/components/callout";
import "theme/components/checkbox";
import "theme/components/divider";
import "theme/components/icon";
import "theme/components/input";
import "theme/components/relative-time";
import "theme/components/split-panel";
import "theme/chrome";
import "theme/icons";

const FEATURES: ShellFeature[] = [
	errorReports,
	fileLinks,
	push,
	sites,
	signIn,
	repoLoad,
	runMenu,
	activity,
	commit,
	github,
	previewWindows
];

const PANE = { "asideDefault": 380, "asideMin": 300 };
const paneMax = (): number => Math.min(600, Math.round(window.innerWidth * 0.45));

function loadPaneWidth(key: string, fallback: number): number {
	try {
		const value = Number(localStorage.getItem("shell:" + key));

		return Number.isFinite(value) && value > 0
			? value
			: fallback;
	} catch {
		return fallback;
	}
}

const RAIL_WIDTH = 68;

type Pane = "agent" | "backlog" | "changes";

// What each of the side's panes is on the rail, while none's open.
const RAIL: Record<Pane, RailItem> = {
	"changes": { "id": "changes", "icon": "panel-right", "label": "Changes", "hint": "Expand changes panel" },
	"backlog": { "id": "backlog", "icon": "list-checks", "label": "Backlog", "hint": "Expand backlog panel" },
	"agent": { "id": "agent", "icon": "bot", "label": "Agent", "hint": "Expand agent panel" }
};

function Shell({ controlled }: { "controlled": Promise<void> }) {
	const [pane, setPane] = useState<Pane | undefined>(undefined);
	const [agentLinked, setAgentLinked] = useState(false);
	const [asideWidth, setAsideWidth] = useState(() => loadPaneWidth("asideWidth", PANE.asideDefault));
	const [shell, setShell] = useState<ShellContext | undefined>(undefined);

	const rhsCollapsed = pane === undefined;
	const toggle = (which: Pane) => { setPane((shown) => (shown === which ? undefined : which)); };

	const appFrameRef = useRef<HTMLIFrameElement>(null);
	const gitPanelRef = useRef<HTMLDivElement>(null);
	const agentRef = useRef<HTMLDivElement>(null);
	const mainRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const appFrame = appFrameRef.current;

		if (appFrame === null) {
			return;
		}

		const shellHub = createHub({ "id": "shell" });

		const appAddress = new URL(location.href);

		appAddress.searchParams.delete("instance");
		void controlled.then(() => {
			performance.mark("shell/app-iframe");
			appFrame.src = appAddress.href;
		});

		reportArchitecture(shellHub);
		relayLoggerToHub(shellHub, "shell");
		tapConsoleAndErrors(shellHub, "shell");
		// (an editor in another's preview window: what its contexts log, and its tools, reach an agent through that one)
		linkPreviewHost(shellHub);
		shellHub.link(windowTransport(appFrame.contentWindow));
		reportShellMetrics(shellHub);

		renderGitPanel(gitPanelRef.current, mainRef.current, shellHub, (<icon-button icon="chevron-right" label="Collapse changes panel" onClick={() => { setPane(undefined); }} />));

		const collapse = document.createElement("icon-button");

		collapse.setAttribute("icon", "chevron-right");
		collapse.setAttribute("label", "Collapse agent panel");
		collapse.addEventListener("click", () => { setPane(undefined); });
		renderAgent(agentRef.current, shellHub, {
			"linked": () => { setAgentLinked(true); },
			"held": () => { setPane("agent"); },
			"end": collapse
		});

		const scheme = window.matchMedia("(prefers-color-scheme: dark)");
		const publishScheme = (): void => {
			shellHub.publish("theme.colorScheme", { "dark": scheme.matches });
		};

		publishScheme();
		scheme.addEventListener("change", publishScheme);
		shellHub.subscribe("backlog.show", () => { setPane("backlog"); });
		shellHub.subscribe("theme.colors", (colors) => {
			applyVsCodeColors(document.body, colors as VsCodeColors);
		});

		const context: ShellContext = {
			"hub": shellHub,
			"rpc": createRpcClient(shellHub),
			"editor": appFrame
		};

		for (const feature of FEATURES) {
			feature.start?.(context);
		}

		setShell(context);
	}, []);

	useEffect(() => {
		try {
			localStorage.setItem("shell:asideWidth", String(asideWidth));
		} catch { /* private mode / disabled */ }
	}, [asideWidth]);

	const onReposition = (event: Event): void => {
		const panel = event.currentTarget as HTMLElement & { "positionInPixels": number };
		const width = Math.max(PANE.asideMin, Math.min(paneMax(), Math.round(panel.positionInPixels)));

		if (!rhsCollapsed && Number.isFinite(width)) {
			setAsideWidth(width);
			// (after its own event, in which it takes no other place)
			queueMicrotask(() => { panel.positionInPixels = width; });
		}
	};

	const controls = (place: ShellFeature["control"]["place"]) => (shell === undefined
		? []
		: FEATURES.flatMap((feature, index) => {
				const { control } = feature;

				return control?.place === place
					? [<control.Control key={index} shell={shell} />]
					: [];
			}));

	return (
		<wa-page class="wa-shell" mobile-breakpoint="0" disable-navigation-toggle>
			<div slot="header" class={"wa-cluster wa-flex-nowrap wa-gap-2xs " + topBar()}>
				<span class="wa-font-weight-semibold wa-color-text-quiet">editor</span>

				{controls("start")}

				<span class={spacer()} />

				{controls("middle")}

				<span class={spacer()} />

				{controls("end")}

				<icon-button icon="panel-right" label="Toggle changes panel" onClick={() => { toggle("changes"); }} />

				<icon-button icon="list-checks" label="Toggle backlog panel" onClick={() => { toggle("backlog"); }} />

				{agentLinked && <icon-button icon="bot" label="Toggle agent panel" onClick={() => { toggle("agent"); }} />}
			</div>

			<wa-split-panel
				class={splitPane()}
				primary="end"
				position-in-pixels={rhsCollapsed
					? RAIL_WIDTH
					: Math.min(asideWidth, paneMax())}
				disabled={rhsCollapsed}
				onwa-reposition={onReposition}
			>
				<div slot="start" ref={mainRef} class={mainWrap()}>
					<iframe ref={appFrameRef} class={editorFrame()} title="editor" allow="cross-origin-isolated" />
				</div>

				<div
					slot="end"
					class={rhsCollapsed
						? "wa-stack wa-align-items-center " + railRegion()
						: "wa-stack wa-gap-0"}
				>
					{rhsCollapsed && (
						<icon-rail
							key="rail"
							items={agentLinked
								? [RAIL.changes, RAIL.backlog, RAIL.agent]
								: [RAIL.changes, RAIL.backlog]}
							onchoose={({ detail }: CustomEvent<Pane>) => { setPane(detail); }}
						/>
					)}

					<div key="git-panel" ref={gitPanelRef} class={sideHost()} hidden={pane !== "changes"} />

					<div key="backlog" class={sideHost()} hidden={pane !== "backlog"}>
						{shell !== undefined && <BacklogPane shell={shell} shown={pane === "backlog"} end={<icon-button icon="chevron-right" label="Collapse backlog panel" onClick={() => { setPane(undefined); }} />} />}
					</div>

					<div key="agent" ref={agentRef} class={sideHost()} hidden={pane !== "agent"} />
				</div>
			</wa-split-panel>

			{shell !== undefined && FEATURES.flatMap((feature, index) => (feature.Overlay === undefined
				? []
				: [<feature.Overlay key={index} shell={shell} />]))}
		</wa-page>
	);
}

export function renderShell(controlled: Promise<void>): void {
	performance.mark("shell/render");
	injectGlobals();
	render(<Shell controlled={controlled} />, document.body);
}
