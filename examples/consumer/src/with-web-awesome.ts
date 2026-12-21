import { page } from "./page";
// Web Awesome first, so the look goes over it.
import { iconButton } from "@brianjenkins94/icon-button";
import "@awesome.me/webawesome/dist/styles/webawesome.css";
import "@awesome.me/webawesome/dist/components/button/button.js";
import "@awesome.me/webawesome/dist/components/checkbox/checkbox.js";
import "@brianjenkins94/vscode-theme";

const button = document.createElement("wa-button");
const checkbox = document.createElement("wa-checkbox");

button.setAttribute("variant", "brand");
button.textContent = "A button";
checkbox.toggleAttribute("checked", true);
checkbox.textContent = "A checkbox";

// Two icon buttons, the second disabled, counting the clicks that reach them.
const clicks = document.createElement("output");
const buttons = [
	iconButton({ "label": "Count" }),
	iconButton({ "label": "Can't count", "disabled": true })
];

clicks.id = "clicks";
clicks.textContent = "0";

for (const each of buttons) {
	each.addEventListener("click", function() {
		clicks.textContent = String(Number(clicks.textContent) + 1);
	});
}

page("With Web Awesome", [button, checkbox, ...buttons, clicks]);
