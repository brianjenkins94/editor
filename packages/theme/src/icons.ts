import { registerIconLibrary } from "@awesome.me/webawesome/dist/components/icon/library.js";
import { AppWindow, Bug, ChevronRight, createElement, Gauge, GitBranch, GitCommit, LogOut, Minus, PanelRight, Play, Plus, RotateCcw, X } from "lucide";

// The icons a page may name, by lucide's kebab-case names: a closed set, as the components are, so another is a line here
// that review sees. Web Awesome's default library is Font Awesome's, fetched from its CDN; these replace it, and its
// components' own icons are its system library's, which they keep.
const ICONS = {
	"app-window": AppWindow,
	"bug": Bug,
	"chevron-right": ChevronRight,
	"gauge": Gauge,
	"git-branch": GitBranch,
	"git-commit": GitCommit,
	"log-out": LogOut,
	"minus": Minus,
	"panel-right": PanelRight,
	"play": Play,
	"plus": Plus,
	"rotate-ccw": RotateCcw,
	"x": X
};

type IconName = keyof typeof ICONS;

// As Web Awesome's own system icons are: a data URL, so nothing is fetched from anywhere.
registerIconLibrary("default", {
	"resolver": function(name) {
		const node = ICONS[name as IconName];

		if (node === undefined) {
			throw new Error("Unable to find the icon " + name + " in theme/icons.");
		}

		return "data:image/svg+xml," + encodeURIComponent(createElement(node).outerHTML);
	}
});
