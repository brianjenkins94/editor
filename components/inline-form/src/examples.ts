import { inlineForm } from "./inline-form";
import "theme/page";

export const examples = {
	"Empty": () => inlineForm({
		"label": "A name",
		"placeholder": "ann",
		"verbatim": true,
		"action": "Add"
	}),
	"It went wrong": () => inlineForm({
		"label": "A name",
		"value": "ann lee",
		"verbatim": true,
		"action": "Add",
		"problem": "A name has no spaces."
	}),
	"Being sent": () => inlineForm({
		"label": "A name",
		"value": "bob",
		"action": "Add",
		"busy": true
	}),
	"Not now": () => inlineForm({
		"label": "A name",
		"value": "bob",
		"action": "Add",
		"disabled": true
	}),
	"A code, to turn something off": () => inlineForm({
		"label": "The code we sent to ann@example.com",
		"placeholder": "ABCD-2345",
		"autocomplete": "one-time-code",
		"verbatim": true,
		"action": "Turn off",
		"variant": "danger"
	}),
	"An email address": () => inlineForm({ "type": "email", "label": "Your email", "action": "Email me a code" }),
	"More than a line": () => inlineForm({ "label": "What happened", "multiline": true, "action": "Send" }),
	"No button, its label only said": () => inlineForm({
		"label": "Address",
		"labelHidden": true,
		"verbatim": true,
		"value": "localhost:4321/"
	})
};
