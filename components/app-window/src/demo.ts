import { vscodeTheme } from "theme/vscode-theme";
import "theme/chrome";
import "theme/components/button";

import "./app-window";

vscodeTheme();

document.querySelector("app-window").addEventListener("app-close", function(event) {
	(event.currentTarget as Element).remove();
});
