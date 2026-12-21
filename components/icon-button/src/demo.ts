import { vscodeTheme } from "theme/vscode-theme";
import "theme/chrome";
import "theme/icons";

import "./icon-button";

vscodeTheme();

const log = document.querySelector("output");

for (const button of document.querySelectorAll("icon-button")) {
	button.addEventListener("click", function() {
		if (button.hasAttribute("data-toggle")) {
			button.toggleAttribute("pressed");
		}

		log.textContent = "Clicked " + button.getAttribute("label") + ".";
	});
}
