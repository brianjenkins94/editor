import { page } from "./page";
import "@brianjenkins94/vscode-theme";

const button = document.createElement("button");
const checkbox = document.createElement("label");
const box = document.createElement("input");

button.textContent = "A button";
box.type = "checkbox";
box.checked = true;
checkbox.append(box, " A checkbox");

page("Without Web Awesome", [button, checkbox]);
