import { iconButton } from "./icon-button";
import "theme/page";

export const examples = {
	"Plain": () => iconButton({ "icon": "play", "label": "Run" }),
	"On": () => iconButton({ "icon": "bug", "label": "DevTools", "pressed": true }),
	"Can't be clicked": () => iconButton({ "icon": "gauge", "label": "Profiling isn't available here", "disabled": true }),
	"Busy": () => iconButton({ "icon": "rotate-ccw", "label": "Restarting", "loading": true }),
	"Rounded": () => iconButton({ "icon": "panel-right", "label": "Expand the panel", "pill": true })
};
