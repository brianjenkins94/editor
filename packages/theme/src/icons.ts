import { registerIconLibrary } from "@awesome.me/webawesome/dist/components/icon/library.js";
import { AppWindow, ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, Bot, Bug, ChevronRight, Circle, CircleCheck, CircleDot, CircleX, createElement, ExternalLink, File, Gauge, GitBranch, GitCommit, Hourglass, Inbox, Keyboard, ListChecks, LogOut, MessageSquare, Minus, OctagonX, PanelRight, Pause, Play, Plus, Repeat, RotateCcw, Search, Trash2, X } from "lucide";

// The icons a page may name, by lucide's kebab-case names: a closed set, as the components are, so another is a line here
// that review sees. Web Awesome's default library is Font Awesome's, fetched from its CDN; these replace it, and its
// components' own icons are its system library's, which they keep.
const ICONS = {
	"app-window": AppWindow,
	"arrow-down": ArrowDown,
	"arrow-right": ArrowRight,
	"arrow-up": ArrowUp,
	"arrow-up-down": ArrowUpDown,
	"bot": Bot,
	"bug": Bug,
	"chevron-right": ChevronRight,
	"circle": Circle,
	"circle-check": CircleCheck,
	"circle-dot": CircleDot,
	"circle-x": CircleX,
	"external-link": ExternalLink,
	"file": File,
	"gauge": Gauge,
	"git-branch": GitBranch,
	"git-commit": GitCommit,
	"hourglass": Hourglass,
	"inbox": Inbox,
	"keyboard": Keyboard,
	"list-checks": ListChecks,
	"log-out": LogOut,
	"message-square": MessageSquare,
	"minus": Minus,
	"octagon-x": OctagonX,
	"panel-right": PanelRight,
	"pause": Pause,
	"play": Play,
	"plus": Plus,
	"repeat": Repeat,
	"rotate-ccw": RotateCcw,
	"search": Search,
	"trash-2": Trash2,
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
