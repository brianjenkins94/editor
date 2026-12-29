import type { DockviewGroupPanel, IDockviewPanel } from "theme/dockview";
import { DockviewComponent, dockviewStyles, getPanelData, themeDark, themeLight } from "theme/dockview";
import { recipe } from "theme/stitches";

// What a window is to the dock it's in: what it shows, and what its tab bar holds while it's the one shown.
export interface Docked {
	"element": HTMLElement;
	"label": string;
	"bar": HTMLElement;
	"askToClose": () => void;
	// The dock changed around it: moved or sized by hand, or which window is shown.
	"dockChanged": (byHand: boolean) => void;
	"cameToFront": () => void;
}

type Floating = ReturnType<DockviewComponent["getFloatingWindowForGroup"]>;

export interface Box { "left": number; "top": number; "width": number; "height": number }

// Over the page, which is reached between the windows.
const over = recipe({
	"position": "fixed",
	"inset": 0,
	"zIndex": "var(--app-window-z, 2147483000)",
	"pointerEvents": "none",
	"& .dv-dockview": { "backgroundColor": "transparent" },
	"& :is(.dv-render-overlay, .dv-popover-anchor)": { "pointerEvents": "auto" },
	"& .dv-resize-container": { "boxSizing": "border-box" },
	"& :is(.dv-tab, .dv-right-actions-container)": { "display": "flex", "alignItems": "center" }
});

// How much of a window stays on the page, however far it's dragged.
const LEAST_SEEN = { "minimumWidthWithinViewport": 100, "minimumHeightWithinViewport": 40 };

// Where a window pulled out by its tab goes, from the pointer: its tab under it.
const TAB_GRIP = { "left": 30, "top": 15 };

const windows = new Map<string, Docked>();
let opened = 0;
let made: DockviewComponent | undefined;

export function floatingOf({ group }: IDockviewPanel): Floating {
	return made.getFloatingWindowForGroup(group);
}

export function boxOf(floating: Floating): Box {
	const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = floating.overlay.element;

	return {
		"left": offsetLeft,
		"top": offsetTop,
		"width": offsetWidth,
		"height": offsetHeight
	};
}

// Its size, where it is. (dockview holds one low on the page by its bottom edge)
export function resize(floating: Floating, size: { "width"?: number; "height"?: number }): void {
	const { left, top } = boxOf(floating);

	floating.position({
		"left": left,
		"top": top,
		...size
	});
}

// What of its height isn't its body's.
export function barHeight(floating: Floating): number {
	const { "element": outer } = floating.overlay;

	return outer.querySelector<HTMLElement>(".dv-tabs-and-actions-container").offsetHeight + outer.offsetHeight - outer.clientHeight;
}

function pullOut(item: DockviewGroupPanel | IDockviewPanel, group: DockviewGroupPanel, at: { "left": number; "top": number }): void {
	const floating = made.getFloatingWindowForGroup(group);

	if (floating.gridview.element.querySelectorAll(".dv-groupview").length === 1 && (item === group || group.panels.length === 1)) {
		floating.position(at);
	} else {
		made.api.addFloatingGroup(item, {
			"x": at.left,
			"y": at.top,
			"width": group.element.offsetWidth,
			"height": group.element.offsetHeight
		});
	}
}

function dock(): DockviewComponent {
	if (made !== undefined) {
		return made;
	}

	const host = document.createElement("div");

	dockviewStyles();
	host.className = over();
	document.body.append(host);

	made = new DockviewComponent(host, {
		"theme": document.querySelector(".wa-dark") === null
			? themeLight
			: themeDark,
		"defaultRenderer": "always",
		"floatingGroupDragHandle": "tabbar",
		"floatingGroupBounds": LEAST_SEEN,
		"transformFloatingGroupDrag": ({ proposed }) => ({
			"left": proposed.left,
			"top": Math.max(0, proposed.top)
		}),
		// (windows go in and beside each other, never into the page, which they'd cover)
		"dndEdges": false,
		"createWatermarkComponent": () => ({
			"element": document.createElement("div"),
			"init": () => undefined
		}),
		"createComponent": ({ id }) => ({
			"element": windows.get(id).element,
			"init": () => undefined
		}),
		"createTabComponent": function({ id }) {
			const element = document.createElement("span");

			element.className = "app-window-title wa-text-truncate";
			element.dataset["window"] = id;

			return {
				"element": element,
				"init": function({ title, api }) {
					element.textContent = title;
					element.title = title;
					api.onDidTitleChange(function(changed) {
						element.textContent = changed.title;
						element.title = changed.title;
					});
				}
			};
		},
		"createRightHeaderActionComponent": function(group) {
			const element = document.createElement("div");
			let listening: { "dispose": () => void } | undefined;
			const show = () => {
				element.replaceChildren(...group.activePanel === undefined
					? []
					: [windows.get(group.activePanel.id).bar]);
			};

			return {
				"element": element,
				"init": function() {
					show();
					listening = group.api.onDidActivePanelChange(show);
				},
				"dispose": () => { listening?.dispose(); }
			};
		}
	});

	made.onDidLayoutChange(function({ reasons }) {
		for (const each of windows.values()) {
			each.dockChanged(reasons.has("geometry"));
		}
	});
	made.onDidActivePanelChange(({ panel }) => { windows.get(panel?.id)?.cameToFront(); });

	// (dockview would close it itself, asking no one)
	host.addEventListener("keydown", function(event) {
		const title = (event.target as Element).closest(".dv-tab")?.querySelector<HTMLElement>("[data-window]");

		if (title !== null && title !== undefined && ["Delete", "Backspace"].includes(event.key)) {
			event.stopPropagation();
			windows.get(title.dataset["window"]).askToClose();
		}
	}, true);

	// A tab let go over the page is a window of its own there.
	const overPage = (event: DragEvent) => (made.id === getPanelData()?.viewId && !host.contains(event.target as Node)
		? getPanelData()
		: undefined);

	window.addEventListener("dragover", function(event) {
		if (overPage(event) !== undefined) {
			event.preventDefault();
		}
	});
	window.addEventListener("drop", function(event) {
		const dragged = overPage(event);

		if (dragged !== undefined) {
			const group = made.getPanel(dragged.groupId);

			event.preventDefault();
			pullOut(dragged.panelId === null
				? group
				: made.getGroupPanel(dragged.panelId), group, {
				"left": Math.max(0, event.clientX - TAB_GRIP.left),
				"top": Math.max(0, event.clientY - TAB_GRIP.top)
			});
		}
	});

	return made;
}

// Puts one in the dock, in a window of its own.
export function open(docked: Docked, { left, top, width, height }: Box): IDockviewPanel {
	opened += 1;

	const id = `window-${String(opened)}`;

	windows.set(id, docked);

	return dock().addPanel({
		"id": id,
		"component": "window",
		"tabComponent": "title",
		"title": docked.label,
		// (so it can be collapsed to its bar)
		"minimumHeight": 0,
		"floating": {
			"x": left,
			"y": top,
			"width": width,
			"height": height
		}
	});
}

// The window under it is in front next. (dockview would bring forward the first one opened)
export function close(panel: IDockviewPanel): void {
	if (windows.delete(panel.id)) {
		if (made.activePanel === panel && panel.group.panels.length === 1) {
			const level = (each: IDockviewPanel) => Number(floatingOf(each).overlay.element.getAttribute("aria-level"));

			made.panels
				.filter((each) => each !== panel && each.api.isVisible)
				.sort((one, other) => level(other) - level(one))[0]
				?.api.setActive();
		}

		made.removePanel(panel);
	}
}
