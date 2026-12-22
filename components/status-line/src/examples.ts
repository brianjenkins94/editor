import { statusLine } from "./status-line";
import "theme/page";

export const examples = {
	"As it stands": () => statusLine({ "text": "Last saved an hour ago." }),
	"It worked": () => statusLine({ "text": "Saved 3 files.", "variant": "success" }),
	"It failed": () => statusLine({ "text": "Couldn't save: the disk is full.", "variant": "danger" }),
	"Nothing to say": () => statusLine()
};
