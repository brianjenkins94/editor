import { page } from "./page";
// Web Awesome first, so the look goes over it.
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

page("With Web Awesome", [button, checkbox]);
