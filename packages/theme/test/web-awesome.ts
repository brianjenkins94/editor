import * as childProcess from "node:child_process";
import { test } from "node:test";
import * as url from "node:url";

// What the components need from Web Awesome (src/web-awesome.ts, components/<name>/custom-elements.json) is derived from
// Web Awesome and the components, so it must be current (D-38). It fails saying how to write them again.
test("derived from Web Awesome: current", () => {
	childProcess.execFileSync(process.execPath, [
		"--import",
		"tsx",
		url.fileURLToPath(new URL("../scripts/web-awesome.ts", import.meta.url)),
		"--check"
	], { "stdio": "inherit" });
});
