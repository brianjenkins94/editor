import { confirmInline } from "./confirm-inline";
import "theme/page";

const erase = { "label": "Erase the disk…", "message": "Everything on it is gone for good.", "action": "Erase it" };
const takeDown = {
	"label": "Take it down…",
	"message": "Nobody can reach it until it's back up.",
	"action": "Take it down",
	"reason": "Why"
};

export const examples = {
	"Not asked yet": () => confirmInline(erase),
	"Asking": () => confirmInline({
		"label": "Pause…",
		"message": "Nobody can send until it's resumed.",
		"action": "Pause it",
		"variant": "warning",
		"open": true
	}),
	"Asking why": () => confirmInline({ ...takeDown, "open": true }),
	"Going ahead": () => confirmInline({ ...erase, "open": true, "busy": true }),
	"It didn't go ahead": () => confirmInline({ ...takeDown, "problem": "It can't be reached." }),
	"Can't be asked for": () => confirmInline({ ...erase, "disabled": true })
};
