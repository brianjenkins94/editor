import { fileRow } from "./file-row";
import "theme/page";

export const examples = {
	"Picked": () => fileRow({ "path": "README.md", "change": "M", "picked": "all" }),
	"Partly picked": () => fileRow({ "path": "src/index.ts", "change": "A", "picked": "some" }),
	"Left out": () => fileRow({ "path": "src/old.ts", "change": "D" }),
	"Open, its path cut short": () => fileRow({
		"path": "packages/a-package-with-a-long-name/src/deeper/and/deeper/still/".repeat(3) + "file.ts",
		"change": "M",
		"picked": "all",
		"current": true
	})
};
