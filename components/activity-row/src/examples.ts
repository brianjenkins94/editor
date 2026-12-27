import { activityRow } from "./activity-row";
import "theme/components/button";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": text, ...set });
const line = (text: string) => Object.assign(document.createElement("div"), { "textContent": text });

export const examples = {
	"Going": () => activityRow({
		"label": "Install",
		"summary": "142 packages",
		"busy": true,
		"children": [
			line("Fetching the 97th.")
		]
	}),
	"Passed": () => activityRow({
		"label": "Build",
		"summary": "the site → 41 files",
		"status": "passed",
		"variant": "success",
		"note": "3.4 s",
		"children": [
			line("Wrote docs/.")
		]
	}),
	"Failed": () => activityRow({
		"label": "Test",
		"summary": "1 of 25 failed",
		"status": "failed",
		"variant": "danger",
		"note": "12 s",
		"children": [
			line("Expected 3, got 4.")
		]
	}),
	"Waiting on someone": () => activityRow({
		"label": "Deploy",
		"summary": "to production",
		"status": "waiting",
		"variant": "warning",
		"actions": [
			button("Go ahead")
		],
		"children": [
			line("What will be deployed.")
		]
	}),
	"Open": () => activityRow({
		"label": "Read",
		"summary": "README.md",
		"open": true,
		"children": [
			line("Its first line.")
		]
	}),
	"With a button at its end": () => activityRow({
		"label": "Watch",
		"busy": true,
		"end": [
			button("Stop")
		],
		"children": [
			line("Since this morning.")
		]
	}),
	"Its summary cut short": () => activityRow({
		"label": "Search",
		"summary": "Every file under packages/ that names a component by its tag, ".repeat(5),
		"note": "0.1 s",
		"children": [
			line("Nothing found.")
		]
	})
};
